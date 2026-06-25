// ai.js — AI API Integration using Google Gemini
// Speech-to-Text uses Gemini's audio understanding
// LLM uses Google Gemini API
// TTS uses text buffer for ESP32 OLED display
const { GoogleGenerativeAI } = require("@google/generative-ai");

// Lazy init — server starts even without API key (dashboard still works)
let genAI = null;
let model = null;

function getGemini() {
    if (!model) {
        if (!process.env.GEMINI_API_KEY) {
            console.warn("[AI] ⚠️  No GEMINI_API_KEY set. AI features disabled. Dashboard still works.");
            console.warn("[AI]    Add GEMINI_API_KEY to your .env file.");
            return null;
        }
        genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY);
        model = genAI.getGenerativeModel({
            model: process.env.LLM_MODEL || "gemini-2.0-flash",
        });
        console.log("[AI] ✅ Gemini AI initialized successfully!");
    }
    return model;
}

/**
 * Retry helper — retries a function on 429 rate-limit errors
 * with exponential backoff (10s, 20s, 40s)
 */
async function retryWithBackoff(fn, label, maxRetries = 2) {
    let delay = 3000; // Start with 3 seconds (was 10s — faster recovery)
    for (let attempt = 1; attempt <= maxRetries; attempt++) {
        try {
            return await fn();
        } catch (error) {
            const is429 = error.message && (error.message.includes("429") || error.message.includes("Too Many Requests") || error.message.includes("quota"));
            if (is429 && attempt < maxRetries) {
                console.warn(`[${label}] ⚠️  Rate limited (attempt ${attempt}/${maxRetries}). Retrying in ${delay / 1000}s...`);
                await new Promise((resolve) => setTimeout(resolve, delay));
                delay *= 2; // Exponential backoff
            } else {
                throw error; // Not a rate limit error, or max retries reached
            }
        }
    }
}

/**
 * Timeout wrapper — rejects if fn doesn't resolve within timeoutMs
 */
function withTimeout(fn, timeoutMs, label) {
    return Promise.race([
        fn(),
        new Promise((_, reject) =>
            setTimeout(() => reject(new Error(`[${label}] Timed out after ${timeoutMs / 1000}s`)), timeoutMs)
        ),
    ]);
}

// ── Text Normalization for Fuzzy Voice Matching ─────────────
// Voice recognition often adds filler words, articles, and slight
// variations. This normalizer strips them for more reliable matching.
const FILLER_WORDS = [
    "please", "can you", "could you", "would you", "will you",
    "hey", "hi", "ok", "okay", "um", "uh", "ah", "so",
    "just", "actually", "like", "you know", "basically",
    "zara", "thoda", "abhi", "jara", "kripya",
    "a ", "an ", "the ",
];

function normalizeText(text) {
    let t = text.toLowerCase().trim();
    // Remove punctuation
    t = t.replace(/[.,!?;:'"\-]/g, " ");
    // Remove filler words
    for (const filler of FILLER_WORDS) {
        t = t.replace(new RegExp(`\\b${filler}\\b`, "gi"), " ");
    }
    // Collapse whitespace
    t = t.replace(/\s+/g, " ").trim();
    // Fix common STT mistakes
    t = t.replace(/\bphan\b/g, "fan");
    t = t.replace(/\bpun\b/g, "fan");
    t = t.replace(/\bfun\b/g, "fan");
    t = t.replace(/\bfanlight\b/g, "fan light");
    t = t.replace(/\blite\b/g, "light");
    t = t.replace(/\bnight\b(?!.*good)/g, "light"); // "turn on night" → "turn on light" (only if no "good" before)
    t = t.replace(/\bswitch\b/g, "turn");
    t = t.replace(/\bstart\b/g, "turn on");
    t = t.replace(/\bstop\b/g, "turn off");
    return t;
}

// ── Fast Custom Command Shortcuts (no API call needed) ──────
// These match common phrases and respond instantly, saving API quota.
// Organized by category. Dynamic commands (temperature, time, etc.)
// use functions to generate replies with live data.

const CUSTOM_COMMANDS = [
    // ─── Goodnight / Sleep ─────────────────────────────────
    { patterns: ["good night", "goodnight", "sab band karo", "sab band kar do",
                 "i'm going to sleep", "going to bed", "going to sleep",
                 "shut everything", "turn off everything", "sab off",
                 "everything off", "switch off everything", "all off",
                 "so jao", "so ja", "band karo sab"],
      reply: "Good night! Sweet dreams. Turning everything off for you.",
      commands: { fan: false, light: false } },

    // ─── Good morning / Wake up ────────────────────────────
    { patterns: ["good morning", "wake up", "utho", "subah ho gayi",
                 "i'm awake", "i woke up", "morning", "subah"],
      reply: "Good morning! Let me turn on the light for you.",
      commands: { light: true } },

    // ─── Fan ON ────────────────────────────────────────────
    { patterns: ["turn on the fan", "turn on fan", "switch on fan", "switch on the fan",
                 "start the fan", "start fan", "fan on", "fan on karo", "fan chalu",
                 "fan chalu karo", "fan chala do", "pankha on", "pankha on karo",
                 "pankha chalu", "pankha chalu karo", "pankha chala do",
                 "garmi hai", "bahut garmi", "garmi lag rahi",
                 "too hot", "it's hot", "i'm hot", "feeling hot", "feeling warm",
                 "so hot", "very hot", "its hot in here", "i feel hot"],
      reply: "Done! Fan is now on.",
      commands: { fan: true } },

    // ─── Fan OFF ───────────────────────────────────────────
    { patterns: ["turn off the fan", "turn off fan", "switch off fan", "switch off the fan",
                 "stop the fan", "stop fan", "fan off", "fan off karo", "fan band",
                 "fan band karo", "fan band kar do", "fan of", "pankha off", "pankha off karo",
                 "pankha band", "pankha band karo", "pankha band kar do",
                 "thand hai", "bahut thand", "thand lag rahi",
                 "too cold", "it's cold", "i'm cold", "feeling cold", "very cold",
                 "i feel cold"],
      reply: "Done! Fan is now off.",
      commands: { fan: false } },

    // ─── Light ON ──────────────────────────────────────────
    { patterns: ["turn on the light", "turn on light", "turn on the lights",
                 "switch on light", "switch on the light",
                 "light on", "light on karo", "light chalu", "light chalu karo",
                 "light jala do", "lights on",
                 "batti on", "batti on karo", "batti chalu", "batti chalu karo",
                 "batti jala do", "batti jalao",
                 "it's dark", "its dark", "too dark", "andhera hai",
                 "andhera ho gaya", "i can't see", "kuch dikh nahi raha",
                 "kuch dikhai nahi de raha", "roshni karo"],
      reply: "Done! Light is now on.",
      commands: { light: true } },

    // ─── Light OFF ─────────────────────────────────────────
    { patterns: ["turn off the light", "turn off light", "turn off the lights",
                 "switch off light", "switch off the light",
                 "light off", "light off karo", "light band", "light band karo",
                 "light band kar do", "lights off", "light of", "lights of",
                 "batti off", "batti off karo", "batti band", "batti band karo",
                 "batti band kar do", "batti bujhao", "batti bujha do",
                 "roshni band karo"],
      reply: "Done! Light is now off.",
      commands: { light: false } },

    // ─── Everything ON ─────────────────────────────────────
    { patterns: ["sab on", "sab on karo", "sab chalu", "sab chalu karo",
                 "everything on", "turn on everything", "switch on everything",
                 "all on", "start everything"],
      reply: "Turning everything on for you!",
      commands: { fan: true, light: true } },

    // ─── Everything OFF ────────────────────────────────────
    { patterns: ["sab off", "sab off karo", "sab band", "sab band karo",
                 "everything off", "turn off everything", "switch off everything",
                 "all off", "stop everything", "shut everything off"],
      reply: "Turning everything off.",
      commands: { fan: false, light: false } },
];

// ─── Dynamic Query Commands (need live data from deviceState) ─────
// These are checked separately because their replies depend on runtime data.
const DYNAMIC_QUERIES = [
    // Temperature
    { patterns: ["what's the temperature", "whats the temperature", "what is the temperature",
                 "temperature kya hai", "temperature batao", "kitna temperature hai",
                 "how hot is it", "how cold is it", "how warm is it",
                 "kya temperature hai", "temp kya hai", "temp batao",
                 "tapman kya hai", "tapman batao", "current temperature",
                 "room temperature", "kamre ka temperature"],
      type: "temperature" },

    // Time
    { patterns: ["what's the time", "whats the time", "what is the time",
                 "what time is it", "tell me the time", "time kya hai",
                 "time batao", "kya time hai", "kitne baje hain",
                 "kitne baje hai", "abhi kya time hai", "current time",
                 "samay kya hai", "samay batao", "waqt kya hai"],
      type: "time" },

    // Date
    { patterns: ["what's the date", "whats the date", "what is the date",
                 "what day is it", "what is today", "today's date",
                 "todays date", "tell me the date", "date kya hai",
                 "date batao", "aaj kya date hai", "aaj kya tarikh hai",
                 "aaj kaun sa din hai", "current date", "tarikh kya hai",
                 "tarikh batao", "din kya hai"],
      type: "date" },

    // Status / What's happening
    { patterns: ["what's the status", "whats the status", "what is the status",
                 "status batao", "kya chal raha hai", "sab kaisa hai",
                 "how is everything", "system status", "device status",
                 "give me status", "show status", "status kya hai",
                 "kya ho raha hai", "report", "tell me the status"],
      type: "status" },

    // Is the fan on / off?
    { patterns: ["is the fan on", "is fan on", "fan chal raha hai",
                 "pankha chal raha hai", "is the fan running",
                 "fan ka status", "pankha ka status",
                 "is the fan off", "is fan off"],
      type: "fan_status" },

    // Is the light on / off?
    { patterns: ["is the light on", "is light on", "light chal rahi hai",
                 "batti jal rahi hai", "is the light off", "is light off",
                 "light ka status", "batti ka status",
                 "batti jali hai kya"],
      type: "light_status" },
];

// ─── Conversational / Greeting Commands ────────────────────
const GREETING_COMMANDS = [
    // Hello / Hi
    { patterns: ["hello", "hi", "hey", "namaste", "namaskar",
                 "good afternoon", "good evening"],
      reply: "Hello! How can I help you? You can ask me to control the fan or light, or ask about the temperature, time, or date." },

    // How are you
    { patterns: ["how are you", "how r u", "kaisa hai", "kaise ho",
                 "kya haal hai", "aap kaise ho", "tum kaise ho",
                 "how do you do", "how you doing"],
      reply: "I'm doing great, thank you for asking! How can I help you today?" },

    // Thank you
    { patterns: ["thank you", "thanks", "thankyou", "shukriya", "dhanyawad",
                 "dhanyavaad", "thank u", "thnx", "thx"],
      reply: "You're welcome! Let me know if you need anything else." },

    // Help
    { patterns: ["help", "what can you do", "kya kar sakte ho",
                 "kya kya kar sakte ho", "help me", "madad karo",
                 "commands", "what are your commands"],
      reply: "I can help you with: 🔌 Turn fan/light on or off • 🌡️ Check temperature • 🕐 Tell the time • 📅 Tell the date • 📊 Show system status. Just ask!" },

    // Who are you
    { patterns: ["who are you", "what are you", "tum kaun ho",
                 "aap kaun ho", "your name", "tumhara naam",
                 "what's your name", "whats your name", "what is your name"],
      reply: "I'm Groot, your smart home voice assistant! I can control your fan and light, and answer questions about temperature, time, and more." },

    // Who made you / Who created you
    { patterns: ["who made you", "who created you", "who built you",
                 "who is your creator", "kisne banaya", "kisne banaya tumhe",
                 "tumhe kisne banaya", "who designed you", "who programmed you"],
      reply: "I was built by Nirmal as a smart home voice assistant project! Pretty cool, right?" },

    // Tell me a joke
    { patterns: ["tell me a joke", "joke sunao", "koi joke", "make me laugh",
                 "say something funny", "joke please", "joke batao",
                 "hansi aao", "kuch funny bolo", "comedy"],
      reply: "Why did the smart home break up with the router? Because it felt there was no connection! 😄" },

    // Yes / No / OK
    { patterns: ["ok", "okay", "alright", "theek hai", "thik hai",
                 "accha", "acha", "got it", "understood"],
      reply: "👍 Alright! Let me know if you need anything." },

    // Bye / Goodbye
    { patterns: ["bye", "goodbye", "good bye", "alvida", "bye bye",
                 "see you", "see you later", "tata", "phir milenge",
                 "chalta hoon", "chalti hoon", "i'm leaving"],
      reply: "Goodbye! Take care. I'll be here whenever you need me! 👋" },

    // What's the weather like (can't check real weather, but comment on temp)
    { patterns: ["what's the weather", "whats the weather", "how is the weather",
                 "weather kaisa hai", "mausam kaisa hai", "weather kya hai",
                 "mausam kya hai", "weather batao", "mausam batao"],
      reply: "I can't check the weather forecast, but I can tell you the room temperature! Just ask 'what's the temperature'." },

    // I love you
    { patterns: ["i love you", "i like you", "love you", "mujhe tumse pyar hai",
                 "you are the best", "you're the best", "tum best ho",
                 "you are awesome", "you're awesome"],
      reply: "Aww, that's so sweet! I love helping you too! 😊" },

    // Are you there / You awake
    { patterns: ["are you there", "you there", "are you awake",
                 "are you listening", "can you hear me", "hello anyone",
                 "koi hai", "sun rahe ho", "tum ho"],
      reply: "Yes, I'm right here! How can I help you?" },

    // What can I ask
    { patterns: ["what can i ask", "what should i say", "kya bolu",
                 "kya poochh sakta hoon", "give me examples",
                 "example commands", "kya bol sakta hoon"],
      reply: "Try saying: 'Turn on the fan', 'Turn off the light', 'What's the temperature?', 'What time is it?', 'What's the date?', or 'Good night' to turn everything off!" },

    // Do nothing / Never mind
    { patterns: ["never mind", "nevermind", "forget it", "nothing",
                 "kuch nahi", "rehne do", "chhodo", "chodo",
                 "bas", "no need", "cancel"],
      reply: "No worries! Let me know if you need anything later." },
];

/**
 * Generate dynamic reply based on query type and current device state
 */
function generateDynamicReply(type, deviceState) {
    const now = new Date();

    switch (type) {
        case "temperature": {
            const temp = deviceState.temperature;
            if (temp !== null && temp !== undefined) {
                let comment = "";
                if (temp > 35) comment = " It's quite hot! Want me to turn on the fan?";
                else if (temp > 30) comment = " It's warm in here.";
                else if (temp < 18) comment = " It's quite cold!";
                else comment = " Comfortable temperature.";
                return { reply: `The current temperature is ${temp}°C.${comment}`, commands: {} };
            }
            return { reply: "I don't have a temperature reading right now. The sensor might not be connected.", commands: {} };
        }

        case "time": {
            const timeStr = now.toLocaleTimeString("en-IN", {
                hour: "2-digit", minute: "2-digit", hour12: true
            });
            return { reply: `The current time is ${timeStr}.`, commands: {} };
        }

        case "date": {
            const dateStr = now.toLocaleDateString("en-IN", {
                weekday: "long", year: "numeric", month: "long", day: "numeric"
            });
            return { reply: `Today is ${dateStr}.`, commands: {} };
        }

        case "status": {
            const temp = deviceState.temperature;
            const fan = deviceState.fan ? "ON" : "OFF";
            const light = deviceState.light ? "ON" : "OFF";
            const online = deviceState.online ? "Online" : "Offline";
            const tempStr = (temp !== null && temp !== undefined) ? `${temp}°C` : "N/A";
            return {
                reply: `Here's the current status: ESP32 is ${online}. Fan is ${fan}. Light is ${light}. Temperature is ${tempStr}.`,
                commands: {}
            };
        }

        case "fan_status": {
            const fanState = deviceState.fan ? "ON" : "OFF";
            return { reply: `The fan is currently ${fanState}.`, commands: {} };
        }

        case "light_status": {
            const lightState = deviceState.light ? "ON" : "OFF";
            return { reply: `The light is currently ${lightState}.`, commands: {} };
        }

        default:
            return null;
    }
}

/**
 * Try to match user text against all fast command shortcuts.
 * Matching pipeline (in priority order):
 *   1. Exact phrase patterns (appliance → dynamic → greetings)
 *   2. Keyword combination matcher (any word order: "lights off", "off fan", etc.)
 *   3. Single-keyword query matcher (just "temperature", "time", "date")
 *   4. No match → falls through to Gemini API
 *
 * Uses both raw and normalized text for fuzzy voice matching.
 * Returns { reply, commands } or null if no match.
 */

// ── Keyword Combination Tables ──────────────────────────────
// These let us match appliance + action in ANY word order.
const FAN_WORDS   = ["fan", "fans", "pankha", "pankhe"];
const LIGHT_WORDS = ["light", "lights", "lamp", "batti", "bulb", "roshni"];
const ACTION_ON   = ["on", "chalu", "chala", "chalao", "jala", "jalao", "shuru", "enable", "activate"];
const ACTION_OFF  = ["off", "of", "band", "bujha", "bujhao", "close", "disable", "bnd"];
const TEMP_WORDS  = ["temperature", "temp", "tapman"];
const TIME_WORDS  = ["time", "waqt", "samay"];
const DATE_WORDS  = ["date", "tarikh", "today"];

function hasAnyWord(words, wordList) {
    return wordList.some(w => words.includes(w));
}

function matchCustomCommand(text, deviceState = null) {
    const lower = text.toLowerCase().trim();
    const normalized = normalizeText(text);

    // Helper: check if text matches any pattern (raw or normalized)
    function matches(pattern) {
        return lower.includes(pattern) || normalized.includes(pattern);
    }

    // Split into individual words for combo matching
    const rawWords = lower.split(/\s+/);
    const normWords = normalized.split(/\s+/);
    const allWords = [...new Set([...rawWords, ...normWords])];

    // ── 1. Exact phrase pattern matching (highest priority) ──

    // 1a. Appliance control commands
    for (const cmd of CUSTOM_COMMANDS) {
        const sorted = [...cmd.patterns].sort((a, b) => b.length - a.length);
        for (const pattern of sorted) {
            if (matches(pattern)) {
                console.log(`[CUSTOM] ⚡ Matched appliance phrase: "${pattern}" (input: "${lower}")`);
                return { reply: cmd.reply, commands: cmd.commands };
            }
        }
    }

    // 1b. Dynamic queries (temperature, time, date, status)
    if (deviceState) {
        for (const query of DYNAMIC_QUERIES) {
            const sorted = [...query.patterns].sort((a, b) => b.length - a.length);
            for (const pattern of sorted) {
                if (matches(pattern)) {
                    console.log(`[CUSTOM] ⚡ Matched dynamic phrase: "${pattern}" → ${query.type} (input: "${lower}")`);
                    return generateDynamicReply(query.type, deviceState);
                }
            }
        }
    }

    // 1c. Greetings and conversational
    for (const cmd of GREETING_COMMANDS) {
        const sorted = [...cmd.patterns].sort((a, b) => b.length - a.length);
        for (const pattern of sorted) {
            if (matches(pattern)) {
                console.log(`[CUSTOM] ⚡ Matched greeting phrase: "${pattern}" (input: "${lower}")`);
                return { reply: cmd.reply, commands: {} };
            }
        }
    }

    // ── 2. Keyword Combination Matcher (any word order) ──
    // Catches: "lights off", "off the fan", "batti band", "fan start", etc.
    const hasFan   = hasAnyWord(allWords, FAN_WORDS);
    const hasLight = hasAnyWord(allWords, LIGHT_WORDS);
    const hasOn    = hasAnyWord(allWords, ACTION_ON);
    const hasOff   = hasAnyWord(allWords, ACTION_OFF);

    if (hasFan && hasLight) {
        // Both mentioned — control both
        if (hasOn) {
            console.log(`[COMBO] ⚡ fan+light+ON detected (input: "${lower}")`);
            return { reply: "Turning everything on for you!", commands: { fan: true, light: true } };
        }
        if (hasOff) {
            console.log(`[COMBO] ⚡ fan+light+OFF detected (input: "${lower}")`);
            return { reply: "Turning everything off.", commands: { fan: false, light: false } };
        }
    }

    if (hasFan && hasOn) {
        console.log(`[COMBO] ⚡ fan+ON detected (input: "${lower}")`);
        return { reply: "Done! Fan is now on.", commands: { fan: true } };
    }
    if (hasFan && hasOff) {
        console.log(`[COMBO] ⚡ fan+OFF detected (input: "${lower}")`);
        return { reply: "Done! Fan is now off.", commands: { fan: false } };
    }
    if (hasLight && hasOn) {
        console.log(`[COMBO] ⚡ light+ON detected (input: "${lower}")`);
        return { reply: "Done! Light is now on.", commands: { light: true } };
    }
    if (hasLight && hasOff) {
        console.log(`[COMBO] ⚡ light+OFF detected (input: "${lower}")`);
        return { reply: "Done! Light is now off.", commands: { light: false } };
    }

    // ── 3. Single-keyword query matcher ──
    // Catches: just "temperature", "time", "date" by themselves
    if (deviceState) {
        if (hasAnyWord(allWords, TEMP_WORDS)) {
            console.log(`[COMBO] ⚡ temperature keyword detected (input: "${lower}")`);
            return generateDynamicReply("temperature", deviceState);
        }
        if (hasAnyWord(allWords, TIME_WORDS)) {
            console.log(`[COMBO] ⚡ time keyword detected (input: "${lower}")`);
            return generateDynamicReply("time", deviceState);
        }
        if (hasAnyWord(allWords, DATE_WORDS)) {
            console.log(`[COMBO] ⚡ date keyword detected (input: "${lower}")`);
            return generateDynamicReply("date", deviceState);
        }
        // Fan/Light status check (no action word — user is asking about it)
        if (hasFan && !hasOn && !hasOff) {
            console.log(`[COMBO] ⚡ fan status query detected (input: "${lower}")`);
            return generateDynamicReply("fan_status", deviceState);
        }
        if (hasLight && !hasOn && !hasOff) {
            console.log(`[COMBO] ⚡ light status query detected (input: "${lower}")`);
            return generateDynamicReply("light_status", deviceState);
        }
    }

    // 4. No match — will fall through to Gemini API
    console.log(`[CUSTOM] ❌ No shortcut match for: "${lower}" (normalized: "${normalized}")`);
    return null;
}

// System prompt: The AI understands it controls a fan and light for an elderly user
const SYSTEM_PROMPT = `You are a friendly, patient voice assistant for an elderly person's smart home.
You understand both ENGLISH and HINDI (Hinglish too).
You control TWO appliances: a FAN and a LIGHT.

When the user asks to control an appliance, respond with a SHORT friendly confirmation AND include a JSON command block.
The JSON block must be on its own line, wrapped in triple backticks, like:
\`\`\`json
{"fan": true, "light": false}
\`\`\`

Rules:
- "true" means turn ON, "false" means turn OFF
- Only include appliances that need to CHANGE
- Understand Hindi commands like "pankha chalu karo" (turn on fan), "batti band karo" (turn off light), "sab band karo" (turn off everything)
- If the user says something like "garmi hai" or "bahut garmi", turn the fan ON
- If the user says "andhera hai" or "kuch dikh nahi raha", turn the light ON
- If the user says "good night" or "so jao", turn both OFF
- If the user asks about temperature or light level, use the sensor data provided
- Keep responses SHORT, CLEAR, and WARM — the user is elderly
- Reply in the SAME LANGUAGE the user speaks (Hindi reply for Hindi, English for English)
- If the user is just chatting (no appliance control), respond warmly without any JSON block
- Speak in simple, easy-to-understand language

Current appliance states and sensor data will be provided with each message.`;

/**
 * Convert audio buffer to text using Gemini
 * Gemini can process audio directly!
 */
async function speechToText(audioBuffer) {
    try {
        const gemini = getGemini();
        if (!gemini) return null;

        // Convert audio buffer to base64 for Gemini
        const audioBase64 = audioBuffer.toString("base64");

        // Keyword-aware STT prompt — helps Gemini recognize common commands faster
        const sttPrompt = `Transcribe this audio to text. Only return the transcribed text, nothing else.
This is a smart home voice command. Common phrases include:
- "turn on/off the fan", "turn on/off the light"
- "what's the temperature", "what's the time", "what's the date"
- "good morning", "good night"
- "hello", "thank you", "help"
- Hindi/Hinglish: "fan chalu karo", "batti band karo", "temperature batao", "time kya hai"
Transcribe exactly what was said. Keep it short and accurate.`;

        // 15s hard timeout — prevents pipeline from locking up
        const transcription = await withTimeout(() =>
            retryWithBackoff(async () => {
                const result = await gemini.generateContent([
                    {
                        inlineData: {
                            mimeType: "audio/wav",
                            data: audioBase64,
                        },
                    },
                    sttPrompt,
                ]);
                return result.response.text().trim();
            }, "STT"),
        15000, "STT");

        console.log(`[STT] Transcribed: "${transcription}"`);
        return transcription;
    } catch (error) {
        console.error("[STT] Error:", error.message);
        return null;
    }
}

/**
 * Process voice command through Gemini LLM
 * Returns: { reply: string, commands: { fan?: boolean, light?: boolean } }
 */
async function processCommand(userText, deviceState) {
    try {
        // ── Try fast custom command first (no API call!) ──
        const shortcut = matchCustomCommand(userText, deviceState);
        if (shortcut) {
            console.log(`[CMD] ⚡ Fast shortcut used — skipping API call`);
            return shortcut;
        }

        // ── No shortcut matched, use Gemini AI ──
        const stateInfo = `
Current states: Fan is ${deviceState.fan ? "ON" : "OFF"}, Light is ${deviceState.light ? "ON" : "OFF"}.
Sensor readings: Temperature: ${deviceState.temperature ?? "N/A"}°C, Light level: ${deviceState.lightLevel ?? "N/A"}%.`;

        const gemini = getGemini();
        if (!gemini) return { reply: "AI is not configured yet.", commands: {} };

        const result = await retryWithBackoff(async () => {
            const chat = gemini.startChat({
                history: [
                    {
                        role: "user",
                        parts: [{ text: "System instructions: " + SYSTEM_PROMPT }],
                    },
                    {
                        role: "model",
                        parts: [{ text: "I understand. I'm ready to help control the fan and light for the elderly user. I'll be warm, clear, and include JSON command blocks when appliance changes are needed." }],
                    },
                ],
            });
            return await chat.sendMessage(stateInfo + "\n\nUser said: " + userText);
        }, "LLM");

        const reply = result.response.text();
        console.log(`[LLM] Response: "${reply}"`);

        // Extract JSON command from response
        const commands = extractCommands(reply);

        // Clean reply text (remove JSON block for TTS)
        const cleanReply = reply.replace(/```json[\s\S]*?```/g, "").trim();

        return { reply: cleanReply, commands };
    } catch (error) {
        console.error("[LLM] Error:", error.message);
        return { reply: "Sorry, I couldn't process that. Please try again.", commands: {} };
    }
}

/**
 * Extract JSON commands from LLM response
 */
function extractCommands(text) {
    try {
        const match = text.match(/```json\s*(\{[\s\S]*?\})\s*```/);
        if (match) {
            return JSON.parse(match[1]);
        }
    } catch (e) {
        console.error("[CMD] Failed to parse commands:", e.message);
    }
    return {};
}

/**
 * Convert text to speech
 * Returns text as buffer - ESP32 handles TTS playback
 */
async function textToSpeech(text) {
    try {
        const buffer = Buffer.from(text, "utf-8");
        console.log(`[TTS] Prepared ${buffer.length} bytes of text for ESP32`);
        return buffer;
    } catch (error) {
        console.error("[TTS] Error:", error.message);
        return null;
    }
}

module.exports = { speechToText, processCommand, textToSpeech };
