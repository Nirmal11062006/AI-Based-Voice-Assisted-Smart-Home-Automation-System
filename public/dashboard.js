// dashboard.js — Smart Home Dashboard WebSocket Client & UI Logic

// ── WebSocket Connection ────────────────────────────────
const WS_URL = `ws://${window.location.host}/dashboard`;
let ws = null;
let reconnectTimer = null;

function connect() {
    ws = new WebSocket(WS_URL);

    ws.onopen = () => {
        console.log("[Dashboard] Connected to server");
        updateConnectionBadge(true);
        clearTimeout(reconnectTimer);
    };

    ws.onmessage = (event) => {
        try {
            const data = JSON.parse(event.data);
            handleMessage(data);
        } catch (e) {
            console.error("[Dashboard] Parse error:", e);
        }
    };

    ws.onclose = () => {
        console.log("[Dashboard] Disconnected, retrying in 3s...");
        updateConnectionBadge(false);
        reconnectTimer = setTimeout(connect, 3000);
    };

    ws.onerror = (err) => {
        console.error("[Dashboard] WebSocket error:", err);
        ws.close();
    };
}

// ── Handle Incoming Messages ────────────────────────────
function handleMessage(data) {
    switch (data.type) {
        case "full_state":
        case "state_update":
            updateDeviceStatus(data.online);
            updateAppliance("fan", data.fan);
            updateAppliance("light", data.light);
            updateSensors(data.temperature, data.lightLevel);
            updateLastSeen(data.lastSeen);
            updateConversationLog(data.conversationLog);
            updatePIR(data.pirDetected);
            updateFanSpeed(data.fanSpeed);
            updateDayNight(data.isNight);

            // Update voice listening status
            if (data.voicePhase !== undefined) {
                updateVoicePhase(data.voicePhase);
            } else if (data.listening !== undefined) {
                // Backward compat: old listening boolean
                updateVoicePhase(data.listening ? "recording" : "idle");
            }
            break;

        default:
            console.log("[Dashboard] Unknown message type:", data.type);
    }
}

// ── UI Update Functions ─────────────────────────────────

function updateConnectionBadge(connected) {
    const badge = document.getElementById("connectionBadge");
    const label = badge.querySelector(".label");

    if (connected) {
        badge.classList.add("connected");
        label.textContent = "Server Connected";
    } else {
        badge.classList.remove("connected");
        label.textContent = "Reconnecting...";
    }
}

function updateDeviceStatus(online) {
    const statusEl = document.getElementById("deviceStatus");
    const dot = statusEl.querySelector(".status-dot");
    const text = statusEl.querySelector(".status-text");

    if (online) {
        dot.className = "status-dot online";
        text.textContent = "ESP32 Online";
    } else {
        dot.className = "status-dot offline";
        text.textContent = "ESP32 Offline";
    }
}

function updateAppliance(name, isOn) {
    const card = document.getElementById(`${name}Card`);
    const toggle = document.getElementById(`${name}Toggle`);
    const state = document.getElementById(`${name}State`);

    if (isOn) {
        card.classList.add("active");
        toggle.classList.add("active");
        state.textContent = "ON";
    } else {
        card.classList.remove("active");
        toggle.classList.remove("active");
        state.textContent = "OFF";
    }
}

function updateSensors(temp, lightLvl) {
    const tempEl = document.getElementById("tempValue");
    const lightEl = document.getElementById("lightValue");

    if (temp !== null && temp !== undefined) {
        tempEl.textContent = parseFloat(temp).toFixed(1);
    } else {
        tempEl.textContent = "--";
    }

    if (lightLvl !== null && lightLvl !== undefined) {
        lightEl.textContent = Math.round(lightLvl);
    } else {
        lightEl.textContent = "--";
    }
}

function updatePIR(pirDetected) {
    const card = document.getElementById("pirCard");
    const dot = document.getElementById("pirDot");
    const text = document.getElementById("pirText");

    if (pirDetected) {
        card.classList.add("detected");
        dot.classList.add("active");
        text.textContent = "Person Detected";
    } else {
        card.classList.remove("detected");
        dot.classList.remove("active");
        text.textContent = "No one";
    }
}

function updateFanSpeed(rpm) {
    const el = document.getElementById("fanSpeedValue");
    if (rpm !== null && rpm !== undefined) {
        el.textContent = Math.round(rpm);
    } else {
        el.textContent = "--";
    }
}

function updateDayNight(isNight) {
    const icon = document.getElementById("dayNightIcon");
    const label = document.getElementById("dayNightLabel");
    const badge = document.getElementById("dayNightBadge");

    if (isNight) {
        icon.textContent = "🌙";
        label.textContent = "Night";
        badge.classList.add("night");
        badge.classList.remove("day");
    } else {
        icon.textContent = "☀️";
        label.textContent = "Day";
        badge.classList.add("day");
        badge.classList.remove("night");
    }
}

function updateLastSeen(lastSeen) {
    const el = document.getElementById("lastSeen");
    if (lastSeen) {
        const date = new Date(lastSeen);
        el.textContent = `Last seen: ${date.toLocaleTimeString()}`;
    } else {
        el.textContent = "Last seen: —";
    }
}

// ── Voice Phase Status (always-listening indicator) ─────
function updateVoicePhase(phase) {
    const card = document.getElementById("voiceCard");
    const indicator = document.getElementById("voiceIndicator");
    const phaseText = document.getElementById("voicePhaseText");
    const phaseHint = document.getElementById("voicePhaseHint");
    const listeningIndicator = document.getElementById("listeningIndicator");

    // Remove all phase classes
    indicator.className = "voice-status-indicator";
    card.className = "card voice-card";

    switch (phase) {
        case "recording":
            indicator.classList.add("phase-recording");
            card.classList.add("voice-recording");
            phaseText.textContent = "🔴 Recording... Speak now!";
            phaseHint.textContent = "Listening to your command";
            if (listeningIndicator) listeningIndicator.classList.add("visible");
            break;

        case "processing":
            indicator.classList.add("phase-processing");
            card.classList.add("voice-processing");
            phaseText.textContent = "⏳ Processing your command...";
            phaseHint.textContent = "AI is understanding your request";
            if (listeningIndicator) listeningIndicator.classList.remove("visible");
            break;

        case "responding":
            indicator.classList.add("phase-responding");
            card.classList.add("voice-responding");
            phaseText.textContent = "🔊 Responding...";
            phaseHint.textContent = "Speaking the response back to you";
            if (listeningIndicator) listeningIndicator.classList.remove("visible");
            break;

        case "idle":
        default:
            indicator.classList.add("phase-idle");
            phaseText.textContent = '🎧 Listening...';
            phaseHint.textContent = 'Say "Hey Groot", or directly: "Light on / Fan off"';
            if (listeningIndicator) listeningIndicator.classList.remove("visible");
            break;
    }
}

// ── Conversation Log (newest first) ─────────────────────
function updateConversationLog(log) {
    if (!log || log.length === 0) return;

    const container = document.getElementById("logContainer");
    const emptyMsg = document.getElementById("logEmpty");

    if (emptyMsg) {
        emptyMsg.remove();
    }

    // Rebuild log entries — newest first (reverse order)
    container.innerHTML = "";
    const reversedLog = [...log].reverse();
    reversedLog.forEach((entry) => {
        const div = document.createElement("div");
        const senderClass = entry.sender.toLowerCase();
        div.className = `log-entry ${senderClass}`;
        div.innerHTML = `
            <span class="log-sender">${escapeHtml(entry.sender)}</span>
            <span class="log-message">${escapeHtml(entry.message)}</span>
            <span class="log-time">${escapeHtml(entry.time)}</span>
        `;
        container.appendChild(div);
    });

    // Scroll to top (newest is at top now)
    container.scrollTop = 0;
}

// ── Controls ────────────────────────────────────────────
function toggleAppliance(name) {
    const card = document.getElementById(`${name}Card`);
    const isCurrentlyOn = card.classList.contains("active");
    const newState = !isCurrentlyOn;

    // Optimistic UI update
    updateAppliance(name, newState);

    // Send to server
    if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({
            type: "control",
            [name]: newState,
        }));
    }
}

// ── Utility ─────────────────────────────────────────────
function escapeHtml(text) {
    const div = document.createElement("div");
    div.textContent = text;
    return div.innerHTML;
}

// ══════════════════════════════════════════════════════════
//  VOICE COMMAND SYSTEM — Speech Recognition Only
//  Uses Web Speech API for "Hey Loki" wake word detection
//  AND for capturing commands (5-second listening window).
//  All voice commands are sent as TEXT to the server,
//  using the same flexible matching as typed commands.
// ══════════════════════════════════════════════════════════

let wakeRecognition = null;       // Always-on wake word listener
let commandRecognition = null;    // 5-second command capture session
let isListeningForWakeWord = false;
let isCapturingCommand = false;
let isCooldown = false;
let commandTimeout = null;
let countdownTimer = null;
let bestTranscript = "";          // Accumulated final transcript (module-scoped for early stop)
let interimTranscript = "";       // Current interim transcript

// ── Check browser support ────────────────────────────────
const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;

function initBrowserMic() {
    if (!SpeechRecognition) {
        console.warn("[MIC] ⚠️ Web Speech API not supported in this browser.");
        updateVoicePhaseText("⚠️ Speech recognition not supported", "Use Chrome or Edge for voice commands");
        return;
    }

    startWakeWordListening();
}

// ══════════════════════════════════════════════════════════
//  PHASE 1: Wake Word Listening (continuous, always-on)
// ══════════════════════════════════════════════════════════
function startWakeWordListening() {
    if (isCapturingCommand || isCooldown) return;

    try {
        if (wakeRecognition) {
            wakeRecognition.abort();
            wakeRecognition = null;
        }

        wakeRecognition = new SpeechRecognition();
        wakeRecognition.continuous = true;
        wakeRecognition.interimResults = true;
        wakeRecognition.lang = "en-US";
        wakeRecognition.maxAlternatives = 3;

        wakeRecognition.onstart = () => {
            isListeningForWakeWord = true;
            console.log("[WAKE] 🎧 Listening for wake word & quick commands...");
            if (!isCapturingCommand) {
                updateVoicePhaseText('🎧 Listening...', 'Say "Hey Groot", or directly: "Light on / Fan off"');
                updateMicButton("idle");
            }
        };

        wakeRecognition.onresult = (event) => {
            if (isCapturingCommand) return;

            for (let i = event.resultIndex; i < event.results.length; i++) {
                const transcript = event.results[i][0].transcript.toLowerCase().trim();
                console.log(`[WAKE] Heard: "${transcript}" (final: ${event.results[i].isFinal})`);

                // ── Quick command detection (no wake word needed!) ──
                const quickCmd = detectQuickCommand(transcript);
                if (quickCmd && event.results[i].isFinal) {
                    console.log(`[WAKE] ⚡ Quick command detected: "${quickCmd}"`);
                    wakeRecognition.abort();
                    isListeningForWakeWord = false;
                    sendDirectTextCommand(quickCmd);
                    return;
                }

                if (detectWakeWord(transcript)) {
                    console.log("[WAKE] 🎯 Wake word detected!");
                    wakeRecognition.abort();
                    isListeningForWakeWord = false;

                    // Check if user said command in the same breath
                    const afterWake = extractCommandAfterWakeWord(transcript);
                    if (afterWake && afterWake.length > 2) {
                        console.log(`[WAKE] ⚡ Command in same breath: "${afterWake}"`);
                        sendDirectTextCommand(afterWake);
                    } else {
                        // No command yet — start 5-second command capture
                        startCommandCapture();
                    }
                    return;
                }
            }
        };

        wakeRecognition.onerror = (event) => {
            console.warn(`[WAKE] Error: ${event.error}`);
            if (event.error === "not-allowed") {
                updateVoicePhaseText("🚫 Microphone access denied", "Allow microphone access in browser settings");
                return;
            }
            if (event.error === "aborted") return;
            setTimeout(() => startWakeWordListening(), 1000);
        };

        wakeRecognition.onend = () => {
            isListeningForWakeWord = false;
            console.log("[WAKE] Speech recognition ended");
            if (!isCapturingCommand && !isCooldown) {
                setTimeout(() => startWakeWordListening(), 500);
            }
        };

        wakeRecognition.start();
    } catch (err) {
        console.error("[WAKE] Failed to start:", err);
        setTimeout(() => startWakeWordListening(), 2000);
    }
}

// ── Wake word detection ──────────────────────────────────
const WAKE_PATTERNS = [
    "hey groot", "he groot", "hey groat", "hey grood",
    "hay groot", "a groot", "hey grout", "hey grot",
    "hello groot", "hi groot", "hey groot.", "hey groot,",
    "hey groot!", "groot",
];

// ── Quick commands (no wake word needed!) ────────────────
// These are detected directly from the always-on listener
const QUICK_COMMANDS = [
    { patterns: ["light on", "lights on", "turn on light", "turn on the light", "turn on the lights"], text: "turn on the light" },
    { patterns: ["light off", "lights off", "light of", "lights of", "turn off light", "turn off the light", "turn off the lights"], text: "turn off the light" },
    { patterns: ["fan on", "turn on fan", "turn on the fan"], text: "turn on the fan" },
    { patterns: ["fan off", "fan of", "turn off fan", "turn off the fan"], text: "turn off the fan" },
];

function detectQuickCommand(text) {
    const lower = text.toLowerCase().trim();
    for (const cmd of QUICK_COMMANDS) {
        for (const pattern of cmd.patterns) {
            if (lower.includes(pattern)) {
                return cmd.text;
            }
        }
    }
    return null;
}

function detectWakeWord(text) {
    return WAKE_PATTERNS.some(pattern => text.includes(pattern));
}

function extractCommandAfterWakeWord(text) {
    const sorted = [...WAKE_PATTERNS].sort((a, b) => b.length - a.length);
    for (const pattern of sorted) {
        const idx = text.indexOf(pattern);
        if (idx !== -1) {
            return text.substring(idx + pattern.length).replace(/^[,\.!\s]+/, "").trim();
        }
    }
    return "";
}

// ══════════════════════════════════════════════════════════
//  PHASE 2: Command Capture (5-second Speech Recognition)
//  Triggered by wake word OR manual tap.
//  Collects everything said during the 5-second window,
//  then sends the best transcript as a text command.
// ══════════════════════════════════════════════════════════
function startCommandCapture() {
    if (isCapturingCommand || isCooldown) {
        console.log("[CMD] ⚠️ Skipping: already capturing or in cooldown");
        return;
    }

    // Stop wake word listener if still running
    if (wakeRecognition) {
        wakeRecognition.abort();
        wakeRecognition = null;
    }

    isCapturingCommand = true;
    isListeningForWakeWord = false;

    console.log("[CMD] 🔴 Capturing command (5s)...");
    updateVoicePhaseText("🔴 Listening... Speak now!", "You have 5 seconds");
    updateMicButton("recording");

    // Reset transcript accumulators
    bestTranscript = "";
    interimTranscript = "";

    try {
        commandRecognition = new SpeechRecognition();
        commandRecognition.continuous = true;
        commandRecognition.interimResults = true;
        commandRecognition.lang = "en-US";
        commandRecognition.maxAlternatives = 3;

        commandRecognition.onresult = (event) => {
            let finalText = "";
            let currentInterim = "";

            for (let i = 0; i < event.results.length; i++) {
                if (event.results[i].isFinal) {
                    finalText += event.results[i][0].transcript + " ";
                } else {
                    currentInterim += event.results[i][0].transcript;
                }
            }

            if (finalText.trim()) {
                bestTranscript = finalText.trim();
                console.log(`[CMD] Final transcript: "${bestTranscript}"`);
            }
            interimTranscript = currentInterim.trim();

            // Show live feedback
            const displayText = bestTranscript || interimTranscript;
            if (displayText) {
                updateVoicePhaseText("🔴 Hearing: " + displayText, "Still listening...");
            }
        };

        commandRecognition.onerror = (event) => {
            console.warn(`[CMD] Recognition error: ${event.error}`);
            if (event.error === "aborted") return;
            if (event.error === "no-speech") {
                // No speech detected — that's ok, we'll handle it at the end
                return;
            }
        };

        commandRecognition.onend = () => {
            console.log("[CMD] Recognition session ended");
            // If recognition ends early (browser silence timeout) and our
            // 5s timer hasn't fired yet, process what we have now
            if (isCapturingCommand && commandTimeout) {
                clearTimeout(commandTimeout);
                commandTimeout = null;
                finishCommandCapture(bestTranscript, interimTranscript);
            }
        };

        commandRecognition.start();
        console.log("[CMD] Speech recognition started for command capture");

        // Visual countdown
        let countdown = 5;
        countdownTimer = setInterval(() => {
            countdown--;
            if (countdown > 0 && isCapturingCommand) {
                const displayText = bestTranscript || interimTranscript;
                if (displayText) {
                    updateVoicePhaseText(`🔴 ${countdown}s — "${displayText}"`, "Speak your command");
                } else {
                    updateVoicePhaseText(`🔴 Listening... ${countdown}s left`, "Speak your command");
                }
            }
        }, 1000);

        // Auto-stop after 5 seconds and process whatever we got
        commandTimeout = setTimeout(() => {
            finishCommandCapture(bestTranscript, interimTranscript);
        }, 5000);

    } catch (err) {
        console.error("[CMD] Failed to start command capture:", err);
        updateVoicePhaseText("🚫 Microphone error", err.message);
        isCapturingCommand = false;
        updateMicButton("idle");
        setTimeout(() => startWakeWordListening(), 2000);
    }
}

// ── Finish command capture and process ───────────────────
function finishCommandCapture(finalText, interimText) {
    // Clean up timers and recognition
    if (countdownTimer) { clearInterval(countdownTimer); countdownTimer = null; }
    if (commandTimeout) { clearTimeout(commandTimeout); commandTimeout = null; }
    if (commandRecognition) {
        try { commandRecognition.abort(); } catch (e) { /* ignore */ }
        commandRecognition = null;
    }

    isCapturingCommand = false;
    updateMicButton("idle");

    // Use final transcript, or fall back to interim
    const command = (finalText || interimText || "").trim();

    if (command.length < 2) {
        console.log("[CMD] ⚠️ No speech detected in 5 seconds");
        updateVoicePhaseText("⚠️ Didn't catch that", "Try saying your command again");
        // Resume wake word listening after a brief pause
        isCooldown = true;
        setTimeout(() => {
            isCooldown = false;
            startWakeWordListening();
        }, 2000);
        return;
    }

    console.log(`[CMD] ✅ Captured command: "${command}"`);
    // Send as text command — same path as typing!
    sendDirectTextCommand(command);
}

// ══════════════════════════════════════════════════════════
//  Send text command to server (shared by voice + typing)
// ══════════════════════════════════════════════════════════
async function sendDirectTextCommand(text) {
    isCapturingCommand = true; // Block new captures
    isCooldown = true;
    updateVoicePhaseText("⏳ Processing...", `"${text}"`);
    updateMicButton("processing");

    try {
        const response = await fetch("/api/text-command", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ text }),
        });
        const data = await response.json();

        if (data.success) {
            console.log(`[CMD] ⚡ Reply: "${data.reply}"`);
            updateVoicePhaseText("✅ Done!", data.reply);
        } else {
            console.error("[CMD] Error:", data.error);
            updateVoicePhaseText("❌ Error", data.error || "Failed to process command");
        }
    } catch (err) {
        console.error("[CMD] Fetch error:", err);
        updateVoicePhaseText("❌ Connection error", "Server may be down");
    }

    // Cooldown, then resume wake word listening
    isCapturingCommand = false;
    setTimeout(() => {
        isCooldown = false;
        updateVoicePhaseText('🎧 Listening...', 'Say "Hey Groot", or directly: "Light on / Fan off"');
        updateMicButton("idle");
        startWakeWordListening();
    }, 3000);
}

// ══════════════════════════════════════════════════════════
//  Push-to-Talk / Mic Button (manual trigger)
//  Tapping starts a 5-second Speech Recognition session.
//  Tapping again during recording stops early and processes.
// ══════════════════════════════════════════════════════════
function togglePushToTalk() {
    if (isCapturingCommand) {
        // Already capturing — stop early and process now
        console.log("[PTT] Manual stop — processing what we have...");
        if (commandTimeout) { clearTimeout(commandTimeout); commandTimeout = null; }
        if (countdownTimer) { clearInterval(countdownTimer); countdownTimer = null; }
        if (commandRecognition) {
            try { commandRecognition.abort(); } catch (e) { /* ignore */ }
            commandRecognition = null;
        }
        // Process accumulated text immediately
        finishCommandCapture(bestTranscript, interimTranscript);
        return;
    }

    if (isCooldown) {
        console.log("[PTT] ⚠️ In cooldown, please wait...");
        return;
    }

    // Stop wake word listener and start command capture
    console.log("[PTT] 🎤 Manual mic tap — starting 5s command capture");
    startCommandCapture();
}

// ── Mic Button Visual State ──────────────────────────────
function updateMicButton(state) {
    const btn = document.getElementById("pushToTalkBtn");
    const voiceIconWrap = document.getElementById("voiceIconWrap");
    const indicator = document.getElementById("voiceIndicator");
    const card = document.getElementById("voiceCard");
    const listeningIndicator = document.getElementById("listeningIndicator");

    // Reset classes
    if (indicator) indicator.className = "voice-status-indicator";
    if (card) card.className = "card voice-card";

    switch (state) {
        case "recording":
            if (btn) {
                btn.textContent = "⏹ Tap to stop early";
                btn.classList.add("recording");
            }
            if (indicator) indicator.classList.add("phase-recording");
            if (card) card.classList.add("voice-recording");
            if (listeningIndicator) listeningIndicator.classList.add("visible");
            break;

        case "processing":
            if (btn) {
                btn.textContent = "⏳ Processing...";
                btn.classList.remove("recording");
            }
            if (indicator) indicator.classList.add("phase-processing");
            if (card) card.classList.add("voice-processing");
            if (listeningIndicator) listeningIndicator.classList.remove("visible");
            break;

        case "idle":
        default:
            if (btn) {
                btn.textContent = "🎤 Tap to Speak";
                btn.classList.remove("recording");
            }
            if (indicator) indicator.classList.add("phase-idle");
            if (listeningIndicator) listeningIndicator.classList.remove("visible");
            break;
    }
}

// ── Helper to update voice UI text directly ──────────────
function updateVoicePhaseText(text, hint) {
    const phaseText = document.getElementById("voicePhaseText");
    const phaseHint = document.getElementById("voicePhaseHint");
    if (phaseText) phaseText.textContent = text;
    if (phaseHint) phaseHint.textContent = hint || "";
}

// ── Text Command Input (type commands directly) ─────────
async function sendTextCommandFromInput() {
    const input = document.getElementById("textCommandInput");
    const btn = document.getElementById("textSendBtn");
    const text = input.value.trim();

    if (!text) return;

    btn.textContent = "⏳...";
    btn.disabled = true;
    input.disabled = true;
    updateVoicePhaseText("⏳ Processing your command...", `"${text}"`);

    try {
        const response = await fetch("/api/text-command", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ text }),
        });
        const data = await response.json();

        if (data.success) {
            console.log(`[TEXT] ✅ Reply: "${data.reply}"`);
            updateVoicePhaseText("✅ Command processed!", data.reply);
        } else {
            console.error("[TEXT] Error:", data.error);
            updateVoicePhaseText("❌ Error", data.error || "Failed to process command");
        }
    } catch (err) {
        console.error("[TEXT] Fetch error:", err);
        updateVoicePhaseText("❌ Connection error", "Server may be down");
    }

    input.value = "";
    btn.textContent = "Send ➤";
    btn.disabled = false;
    input.disabled = false;
    input.focus();

    setTimeout(() => {
        updateVoicePhaseText('🎧 Listening...', 'Say "Hey Groot", or directly: "Light on / Fan off"');
    }, 5000);
}

// ── Initialize ──────────────────────────────────────────
connect();

// Start voice system after a short delay (let WebSocket connect first)
setTimeout(() => {
    initBrowserMic();
}, 1500);
