// server.js — Main Server: Express + WebSocket for ESP32 & Dashboard
require("dotenv").config();
const fs = require("fs");
const logFile = fs.createWriteStream("debug.log", { flags: "w" });
const origLog = console.log;
const origErr = console.error;
const origWarn = console.warn;
console.log = (...args) => { const msg = args.join(" "); origLog(msg); logFile.write(msg + "\n"); };
console.error = (...args) => { const msg = "ERROR: " + args.join(" "); origErr(msg); logFile.write(msg + "\n"); };
console.warn = (...args) => { const msg = "WARN: " + args.join(" "); origWarn(msg); logFile.write(msg + "\n"); };
const express = require("express");
const http = require("http");
const { WebSocketServer } = require("ws");
const path = require("path");
const { speechToText, processCommand, textToSpeech } = require("./ai");

const app = express();
const server = http.createServer(app);
const wss = new WebSocketServer({ server });

// ── Heartbeat: Ping/Pong to keep connections alive ──────────────
// Very lenient for ESP32: allow 5 missed pongs before terminating (WiFi hotspot is flaky)
// Dashboard connections are terminated after 2 missed pongs
setInterval(() => {
    wss.clients.forEach((ws) => {
        if (ws.missedPongs === undefined) ws.missedPongs = 0;
        const isESP32 = ws.clientType === 'esp32';
        const maxMissed = isESP32 ? 5 : 2;  // ESP32 gets 5 chances, dashboards get 2
        if (ws.isAlive === false) {
            ws.missedPongs++;
            if (ws.missedPongs >= maxMissed) {
                console.log(`[WS] Terminating dead connection (missed ${ws.missedPongs} pongs, type: ${ws.clientType || 'unknown'})`);
                return ws.terminate();
            } else {
                console.log(`[WS] Missed pong from ${ws.clientType || 'unknown'} (${ws.missedPongs}/${maxMissed})`);
            }
        } else {
            ws.missedPongs = 0;
        }
        ws.isAlive = false;
        ws.ping();
    });
}, 60000);  // Check every 60s (was 45s)

const PORT = process.env.SERVER_PORT || 3000;

// ── Device State ────────────────────────────────────────────────
const deviceState = {
    online: false,
    fan: false,
    light: false,
    temperature: null,
    lightLevel: null,
    pirDetected: false,
    fanSpeed: null,
    ldrRaw: null,
    ldrAnalog: null,
    isNight: false,
    lastSeen: null,
    conversationLog: [],
    voicePhase: "idle",       // idle | recording | processing | responding
    isProcessingVoice: false, // Prevents overlapping STT/LLM calls
};

// Track connected clients
let espClient = null;
const dashboardClients = new Set();

// ── Serve Dashboard ─────────────────────────────────────────────
app.use(express.static(path.join(__dirname, "public")));
app.use(express.json());

// REST API for dashboard
app.get("/api/status", (req, res) => {
    res.json(deviceState);
});

app.post("/api/control", (req, res) => {
    const { fan, light } = req.body;
    const commands = {};
    if (fan !== undefined) commands.fan = fan;
    if (light !== undefined) commands.light = light;

    // Apply state changes
    if (commands.fan !== undefined) deviceState.fan = commands.fan;
    if (commands.light !== undefined) deviceState.light = commands.light;

    // Send to ESP32
    if (espClient && espClient.readyState === 1) {
        espClient.send(JSON.stringify({ type: "command", ...commands }));
    }

    // Log it
    addToLog("Dashboard", `Manual control: ${JSON.stringify(commands)}`);
    broadcastToDashboards();
    res.json({ success: true, state: deviceState });
});

// Text command API — type commands directly (no microphone needed)
app.post("/api/text-command", async (req, res) => {
    const { text } = req.body;
    if (!text || text.trim().length < 1) {
        return res.json({ success: false, error: "No text provided" });
    }

    console.log(`[TEXT-CMD] Received: "${text}"`);
    addToLog("User", text);

    try {
        deviceState.voicePhase = "processing";
        broadcastToDashboards();

        const { reply, commands } = await processCommand(text, deviceState);
        console.log(`[TEXT-CMD] Reply: "${reply}"`);
        console.log(`[TEXT-CMD] Commands: ${JSON.stringify(commands)}`);

        // Apply commands
        if (commands.fan !== undefined) deviceState.fan = commands.fan;
        if (commands.light !== undefined) deviceState.light = commands.light;

        // Send to ESP32
        if (espClient && espClient.readyState === 1 && Object.keys(commands).length > 0) {
            espClient.send(JSON.stringify({ type: "command", ...commands }));
            console.log(`[TEXT-CMD] ✅ Commands sent to ESP32`);
        }

        addToLog("Assistant", reply);
        deviceState.voicePhase = "idle";
        broadcastToDashboards();

        res.json({ success: true, reply, commands, state: deviceState });
    } catch (error) {
        console.error("[TEXT-CMD] Error:", error.message);
        deviceState.voicePhase = "idle";
        broadcastToDashboards();
        res.json({ success: false, error: error.message });
    }
});

// ── WebSocket Server ────────────────────────────────────────────
wss.on("connection", (ws, req) => {
    const clientType = req.url;
    console.log(`[WS] New connection: ${clientType}`);

    if (clientType === "/esp32") {
        handleESP32(ws);
    } else if (clientType === "/dashboard") {
        handleDashboard(ws);
    } else {
        // Default: treat as dashboard
        handleDashboard(ws);
    }
});

// ── ESP32 Handler ───────────────────────────────────────────────
function handleESP32(ws) {
    // If there's an existing ESP32 connection, close it cleanly
    if (espClient && espClient.readyState === 1) {
        console.log("[ESP32] Replacing existing ESP32 connection");
        espClient.close();
    }
    espClient = ws;
    ws.isAlive = true;
    ws.missedPongs = 0;
    ws.clientType = "esp32";
    deviceState.online = true;
    deviceState.lastSeen = new Date().toISOString();
    broadcastToDashboards();
    console.log("[ESP32] Device connected");

    // Heartbeat: mark alive on pong
    ws.on("pong", () => {
        ws.isAlive = true;
    });

    ws.on("error", (err) => {
        console.error("[ESP32] WebSocket error:", err.message);
    });

    let audioChunks = [];
    let isRecording = false;
    let recordingTimeout = null;

    ws.on("message", async (data, isBinary) => {
        try {
            // ★ Log ALL incoming ESP32 messages for debugging
            if (!isBinary) {
                console.log(`[ESP32-RAW] Text message: ${data.toString().substring(0, 200)}`);
            } else {
                console.log(`[ESP32-RAW] Binary message: ${data.length} bytes`);
            }
            if (isBinary) {
                // Binary data = audio from microphone
                // ALWAYS store binary data if we got audio_start (even if isRecording glitch)
                audioChunks.push(Buffer.from(data));
                console.log(`[ESP32] Binary chunk: ${data.length} bytes (total chunks: ${audioChunks.length}, totalSize: ${audioChunks.reduce((s, c) => s + c.length, 0)} bytes)`);
            } else {
                // Text data = JSON messages
                const raw = data.toString();
                const msg = JSON.parse(raw);

                switch (msg.type) {
                    case "audio_start":
                        // Ignore if already recording (duplicate audio_start)
                        if (isRecording) {
                            console.log("[ESP32] ⚠️  Duplicate audio_start ignored (already recording)");
                            break;
                        }
                        // ESP32 started recording
                        isRecording = true;
                        audioChunks = [];
                        console.log("[ESP32] 🎙️ Recording started...");
                        deviceState.voicePhase = "recording";
                        broadcastToDashboards();
                        
                        // Safety timeout: auto-end recording after 20 seconds
                        recordingTimeout = setTimeout(async () => {
                            if (isRecording) {
                                console.log("[ESP32] ⚠️  Recording timeout (20s). Auto-ending...");
                                isRecording = false;
                                const totalSize = audioChunks.reduce((s, c) => s + c.length, 0);
                                if (audioChunks.length > 0 && totalSize > 500) {
                                    await processAudioFromESP32(Buffer.concat(audioChunks));
                                }
                                audioChunks = [];
                                deviceState.voicePhase = "idle";
                                broadcastToDashboards();
                            }
                        }, 20000);
                        break;

                    case "audio_end":
                        // ESP32 stopped recording, wait briefly for any remaining chunks then process
                        if (recordingTimeout) clearTimeout(recordingTimeout);
                        isRecording = false;

                        // Small delay to allow any buffered binary chunks to arrive
                        await new Promise(resolve => setTimeout(resolve, 300));

                        const totalSize = audioChunks.reduce((s, c) => s + c.length, 0);
                        console.log(`[ESP32] 🎙️ Recording ended. ${audioChunks.length} chunks, ${totalSize} bytes total.`);

                        if (audioChunks.length > 0 && totalSize > 500) {
                            const audioBuffer = Buffer.concat(audioChunks);
                            console.log(`[ESP32] Processing ${audioBuffer.length} bytes of audio...`);
                            await processAudioFromESP32(audioBuffer);
                        } else {
                            console.log(`[ESP32] ⚠️  No usable audio chunks! (${audioChunks.length} chunks, ${totalSize} bytes)`);
                        }
                        audioChunks = [];
                        deviceState.voicePhase = "idle";
                        broadcastToDashboards();
                        break;

                    case "text_command":
                        // ESP32 sends a text command directly (bypasses STT)
                        if (msg.text && msg.text.trim().length > 0) {
                            console.log(`[ESP32-TEXT] Received: "${msg.text}"`);
                            addToLog("User", msg.text);
                            deviceState.voicePhase = "processing";
                            broadcastToDashboards();

                            const { reply, commands } = await processCommand(msg.text, deviceState);
                            if (commands.fan !== undefined) deviceState.fan = commands.fan;
                            if (commands.light !== undefined) deviceState.light = commands.light;

                            if (espClient && espClient.readyState === 1 && Object.keys(commands).length > 0) {
                                espClient.send(JSON.stringify({ type: "command", ...commands }));
                            }

                            addToLog("Assistant", reply);
                            await sendVoiceResponse(reply);

                            deviceState.voicePhase = "idle";
                            broadcastToDashboards();
                        }
                        break;

                    case "sensor_data":
                        // Periodic sensor updates from RA6E2 via ESP32
                        ws.isAlive = true;  // ★ Implicit heartbeat — sensor data = alive
                        deviceState.temperature = msg.temperature;
                        deviceState.lightLevel = msg.lightLevel;
                        if (msg.pirDetected !== undefined) deviceState.pirDetected = msg.pirDetected;
                        if (msg.fanSpeed !== undefined) deviceState.fanSpeed = msg.fanSpeed;
                        if (msg.ldrRaw !== undefined) deviceState.ldrRaw = msg.ldrRaw;
                        if (msg.ldrAnalog !== undefined) deviceState.ldrAnalog = msg.ldrAnalog;
                        if (msg.isNight !== undefined) deviceState.isNight = msg.isNight;
                        if (msg.fan !== undefined) deviceState.fan = msg.fan;
                        if (msg.light !== undefined) deviceState.light = msg.light;
                        deviceState.lastSeen = new Date().toISOString();
                        broadcastToDashboards();
                        break;

                    case "state_update":
                        // ESP32 confirms relay states
                        if (msg.fan !== undefined) deviceState.fan = msg.fan;
                        if (msg.light !== undefined) deviceState.light = msg.light;
                        broadcastToDashboards();
                        break;

                    default:
                        console.log("[ESP32] Unknown message:", msg);
                }
            }
        } catch (err) {
            console.error("[ESP32] Message error:", err.message);
        }
    });

    ws.on("close", (code, reason) => {
        if (espClient === ws) {
            espClient = null;
            deviceState.online = false;
            broadcastToDashboards();
        }
        console.log(`[ESP32] Device disconnected - code: ${code}, reason: ${reason || 'none'}`);
        console.log(`[ESP32] Will reconnect automatically (ESP32 reconnectInterval=3s)`);
    });
}

// ── Process Audio Pipeline ──────────────────────────────────────
async function processAudioFromESP32(audioBuffer) {
    if (deviceState.isProcessingVoice) {
        console.log(`[PIPELINE] ⚠️ Pipeline busy, dropping incoming audio request (${audioBuffer.length} bytes)`);
        return;
    }
    
    // Minimum reasonable audio size (WAV header=44 + at least some audio)
    if (audioBuffer.length < 500) {
        console.log(`[PIPELINE] ⚠️ Audio too short (${audioBuffer.length} bytes), dropping`);
        return;
    }

    // Log audio quality info
    const durationEstimate = ((audioBuffer.length - 44) / (16000 * 2)).toFixed(1); // 16kHz 16-bit mono
    console.log(`[PIPELINE] Audio: ${audioBuffer.length} bytes ≈ ${durationEstimate}s of speech`);

    deviceState.isProcessingVoice = true;
    console.log(`[PIPELINE] ═══════════════════════════════════════`);
    console.log(`[PIPELINE] Processing ${audioBuffer.length} bytes of audio...`);

    try {
        // Step 1: Speech to Text
        console.log(`[PIPELINE] Step 1: Speech-to-Text...`);
        deviceState.voicePhase = "processing";
        broadcastToDashboards();
        const userText = await speechToText(audioBuffer);
        console.log(`[PIPELINE] STT result: "${userText}"`);
        if (!userText || userText.length < 2) {
            console.log(`[PIPELINE] ❌ STT failed - no valid text returned`);
            deviceState.voicePhase = "responding";
            broadcastToDashboards();
            await sendVoiceResponse("Sorry, I couldn't hear you clearly. Could you say that again?");
            return;
        }

        addToLog("User", userText);

        // Step 2: LLM processes the command
        console.log(`[PIPELINE] Step 2: LLM processing...`);
        const { reply, commands } = await processCommand(userText, deviceState);
        console.log(`[PIPELINE] LLM reply: "${reply}"`);
        console.log(`[PIPELINE] Commands extracted: ${JSON.stringify(commands)}`);

        // Step 3: Apply commands to device state
        if (commands.fan !== undefined) deviceState.fan = commands.fan;
        if (commands.light !== undefined) deviceState.light = commands.light;
        console.log(`[PIPELINE] Step 3: State updated - fan=${deviceState.fan}, light=${deviceState.light}`);

        // Step 4: Send commands to ESP32
        if (espClient && espClient.readyState === 1 && Object.keys(commands).length > 0) {
            espClient.send(JSON.stringify({ type: "command", ...commands }));
            console.log(`[PIPELINE] Step 4: ✅ Commands sent to ESP32`);
        } else {
            console.log(`[PIPELINE] Step 4: ⚠️  No commands to send (espClient=${!!espClient}, commands=${JSON.stringify(commands)})`);
        }

        addToLog("Assistant", reply);

        // Step 5: Convert reply to speech and send back
        console.log(`[PIPELINE] Step 5: Sending voice response...`);
        deviceState.voicePhase = "responding";
        broadcastToDashboards();
        await sendVoiceResponse(reply);

        console.log(`[PIPELINE] ✅ Pipeline complete, dashboard broadcast sent`);
        console.log(`[PIPELINE] ═══════════════════════════════════════`);
    } finally {
        deviceState.isProcessingVoice = false;
        deviceState.voicePhase = "idle";
        broadcastToDashboards();
    }
}

async function sendVoiceResponse(text) {
    const audioBuffer = await textToSpeech(text);
    if (audioBuffer && espClient && espClient.readyState === 1) {
        // Send audio start marker
        espClient.send(JSON.stringify({ type: "tts_start", text }));
        // Send audio data as binary
        espClient.send(audioBuffer);
        // Send audio end marker
        espClient.send(JSON.stringify({ type: "tts_end" }));
    }
}

// ── Dashboard Handler ───────────────────────────────────────────
function handleDashboard(ws) {
    dashboardClients.add(ws);
    ws.isAlive = true;
    ws.missedPongs = 0;
    ws.clientType = "dashboard";
    console.log(`[DASH] Dashboard connected (${dashboardClients.size} total)`);

    // Heartbeat: mark alive on pong
    ws.on("pong", () => {
        ws.isAlive = true;
    });

    // Send current state immediately
    ws.send(JSON.stringify({ type: "full_state", ...deviceState }));

    // Dashboard audio recording state
    let dashAudioChunks = [];
    let dashIsRecording = false;

    ws.on("message", async (data, isBinary) => {
        try {
            if (isBinary) {
                // Binary data = audio from browser microphone
                if (dashIsRecording) {
                    dashAudioChunks.push(data);
                    console.log(`[DASH] Audio chunk received: ${data.length} bytes (total chunks: ${dashAudioChunks.length})`);
                }
                return;
            }

            const msg = JSON.parse(data.toString());

            if (msg.type === "control") {
                // Manual control from dashboard
                const commands = {};
                if (msg.fan !== undefined) commands.fan = msg.fan;
                if (msg.light !== undefined) commands.light = msg.light;

                if (commands.fan !== undefined) deviceState.fan = commands.fan;
                if (commands.light !== undefined) deviceState.light = commands.light;

                if (espClient && espClient.readyState === 1) {
                    espClient.send(JSON.stringify({ type: "command", ...commands }));
                }

                addToLog("Dashboard", `Manual: ${JSON.stringify(commands)}`);
                broadcastToDashboards();
            }
            else if (msg.type === "dashboard_audio_start") {
                // Dashboard started recording from browser mic
                dashIsRecording = true;
                dashAudioChunks = [];
                console.log("[DASH] 🎙️ Browser mic recording started...");
                deviceState.voicePhase = "recording";
                broadcastToDashboards();
            }
            else if (msg.type === "dashboard_audio_end") {
                // Dashboard finished recording, process audio
                dashIsRecording = false;
                console.log(`[DASH] 🎙️ Browser mic recording ended. ${dashAudioChunks.length} chunks received.`);
                deviceState.voicePhase = "idle";
                broadcastToDashboards();

                if (dashAudioChunks.length > 0) {
                    const audioBuffer = Buffer.concat(dashAudioChunks);
                    console.log(`[DASH] Processing ${audioBuffer.length} bytes of dashboard audio...`);
                    await processAudioFromESP32(audioBuffer);
                } else {
                    console.log("[DASH] ⚠️ No audio chunks received from dashboard!");
                }
                dashAudioChunks = [];
            }
        } catch (err) {
            console.error("[DASH] Message error:", err.message);
        }
    });

    ws.on("close", () => {
        dashboardClients.delete(ws);
        console.log(`[DASH] Dashboard disconnected (${dashboardClients.size} total)`);
    });
}

// ── Helpers ─────────────────────────────────────────────────────
function addToLog(sender, message) {
    const entry = {
        time: new Date().toLocaleTimeString(),
        sender,
        message,
    };
    deviceState.conversationLog.push(entry);
    // Keep last 50 entries
    if (deviceState.conversationLog.length > 50) {
        deviceState.conversationLog.shift();
    }
}

function broadcastToDashboards(extra = {}) {
    const payload = JSON.stringify({ type: "state_update", ...deviceState, ...extra });
    for (const client of dashboardClients) {
        if (client.readyState === 1) {
            client.send(payload);
        }
    }
}

// ── Start Server ────────────────────────────────────────────────
server.listen(PORT, () => {
    const os = require("os");
    const nets = os.networkInterfaces();
    const ips = [];
    for (const iface of Object.values(nets)) {
        for (const alias of iface) {
            if (alias.family === "IPv4" && !alias.internal) {
                ips.push(alias.address);
            }
        }
    }
    const networkLines = ips.map(ip =>
        `║   🌐 Network:   http://${ip}:${PORT}  (use this IP in ESP32 config.h)  ║`
    ).join("\n");

    console.log(`
╔══════════════════════════════════════════════════════════════════╗
║   🏠 Smart Home Voice Assistant Server                          ║
║   📡 HTTP:      http://localhost:${PORT}                           ║
║   🔌 ESP32 WS:  ws://localhost:${PORT}/esp32                       ║
║   💻 Dashboard: http://localhost:${PORT}                           ║
${networkLines}
╚══════════════════════════════════════════════════════════════════╝
    `);
});
