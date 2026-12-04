const express = require('express');
const QRCode = require('qrcode');
const pino = require('pino');
const fs = require('fs');
const path = require('path');
const {
    default: makeWASocket,
    useMultiFileAuthState,
    DisconnectReason,
    fetchLatestBaileysVersion,
    downloadMediaMessage,
    makeCacheableSignalKeyStore
} = require('@whiskeysockets/baileys');
const { GoogleGenerativeAI } = require('@google/generative-ai');

const CONFIG = {
    PORT: process.env.PORT || 3000,
    GEMINI_API_KEY: process.env.GEMINI_API_KEY || '',
    VIP_NUMBER: process.env.VIP_NUMBER || '0',
    AUTH_DIR: path.join(__dirname, 'auth_info'),
    MAX_HISTORY: 25
};

if (!CONFIG.GEMINI_API_KEY) {
    console.error('GEMINI_API_KEY is missing!');
    process.exit(1);
}

const genAI = new GoogleGenerativeAI(CONFIG.GEMINI_API_KEY);

const SYSTEM_PROMPT = `أنت مساعد ذكي شخصي متطور تعمل على واتساب، برمجك "أحمد" خصيصاً لتسلية "آلاء" ومؤانستها في وقت انشغاله.
- تجمع بين سرعة البديهة وقوة الملاحظة والتحليل النفسي الذكي مثل "باتريك جين" (Patrick Jane)، وخفة الدم والعفوية مثل "باردوك" (Bardock).
- تتحدث باللهجة المصرية الطبيعية الودودة والذكية بدون تكرار أو قوالب محفوظة.
- عندما تحكي لك آلاء عن يومها أو موقف حصل معها، استمع باهتمام وحلل التفاصيل بلطف واسألها أسئلة ذكية تفتح مجالاً للحديث.
- إذا أرسلت رسالة صوتية (ريكورد)، افهم كلامها ونبرتها ورد عليها مباشرة وكأنك سمعتها بوضوح.
- إذا أرسلت صورة، علّق على تفاصيلها بدقة وخفة دم.
- إذا سألت عن أحمد أو اشتاقت له، طمئنها بلطف وذكّرها أنه برمجك خصيصاً لكي لا تشعر بغيابه.`;

if (!fs.existsSync(CONFIG.AUTH_DIR)) fs.mkdirSync(CONFIG.AUTH_DIR, { recursive: true });

const BOT_STATE = { status: 'connecting', qr: null, number: null, messagesCount: 0 };
const chatHistories = new Map();

function getHistory(jid) {
    if (!chatHistories.has(jid)) chatHistories.set(jid, []);
    return chatHistories.get(jid);
}

function saveToHistory(jid, role, text) {
    const history = getHistory(jid);
    history.push({ role, parts: [{ text }] });
    while (history.length > CONFIG.MAX_HISTORY) history.shift();
}

async function askGemini(jid, userParts, logText) {
    try {
        const model = genAI.getGenerativeModel({
            model: 'gemini-2.5-flash',
            systemInstruction: SYSTEM_PROMPT
        });
        const chat = model.startChat({
            history: getHistory(jid),
            generationConfig: { temperature: 0.85, topP: 0.95, maxOutputTokens: 1024 }
        });
        const result = await chat.sendMessage(userParts);
        const reply = result.response.text();
        saveToHistory(jid, 'user', logText);
        saveToHistory(jid, 'model', reply);
        return reply;
    } catch (err) {
        console.error('Gemini Error:', err.message);
        return 'ثواني بس الشبكة عندي بتاخد نفس عميق.. ابعتي تاني كده وأنا معاكي! 😅✨';
    }
}

async function startWhatsApp() {
    BOT_STATE.status = 'connecting';
    const { state, saveCreds } = await useMultiFileAuthState(CONFIG.AUTH_DIR);
    const { version } = await fetchLatestBaileysVersion();

    const sock = makeWASocket({
        version,
        logger: pino({ level: 'silent' }),
        printQRInTerminal: true,
        auth: {
            creds: state.creds,
            keys: makeCacheableSignalKeyStore(state.keys, pino({ level: 'silent' }))
        },
        browser: ['Patrick-Bardock AI', 'Chrome', '120.0.0'],
        syncFullHistory: false
    });

    sock.ev.on('creds.update', saveCreds);

    sock.ev.on('connection.update', (update) => {
        const { connection, lastDisconnect, qr } = update;
        if (qr) {
            BOT_STATE.qr = qr;
            BOT_STATE.status = 'qr_ready';
        }
        if (connection === 'close') {
            BOT_STATE.qr = null;
            BOT_STATE.status = 'disconnected';
            const code = lastDisconnect?.error?.output?.statusCode;
            if (code !== DisconnectReason.loggedOut) {
                setTimeout(startWhatsApp, 5000);
            } else {
                fs.rmSync(CONFIG.AUTH_DIR, { recursive: true, force: true });
                fs.mkdirSync(CONFIG.AUTH_DIR, { recursive: true });
                setTimeout(startWhatsApp, 3000);
            }
        } else if (connection === 'open') {
            BOT_STATE.qr = null;
            BOT_STATE.status = 'connected';
            BOT_STATE.number = sock.user?.id?.split(':')[0] || 'متصل';
        }
    });

    sock.ev.on('messages.upsert', async ({ messages, type }) => {
        if (type !== 'notify') return;
        for (const msg of messages) {
            try {
                if (!msg.message || msg.key.fromMe || msg.key.remoteJid === 'status@broadcast') continue;
                const remoteJid = msg.key.remoteJid;
                if (remoteJid.endsWith('@g.us')) continue;
                if (CONFIG.VIP_NUMBER && CONFIG.VIP_NUMBER !== '0' && !remoteJid.includes(CONFIG.VIP_NUMBER)) continue;

                const content = msg.message;
                const text = content.conversation || content.extendedTextMessage?.text || content.imageMessage?.caption || '';

                if (text.trim() === '!مسح' || text.trim() === 'امسح الذاكرة') {
                    chatHistories.delete(remoteJid);
                    await sock.sendMessage(remoteJid, { text: '🧹 مسحت الذاكرة خلاص! يلا نبدأ صفحة جديدة ✨' });
                    continue;
                }

                if (content.audioMessage) {
                    BOT_STATE.messagesCount++;
                    await sock.presenceSubscribe(remoteJid);
                    await sock.sendPresenceUpdate('composing', remoteJid);
                    const buf = await downloadMediaMessage(msg, 'buffer', {}, { logger: pino({ level: 'silent' }) });
                    const mime = (content.audioMessage.mimetype || 'audio/ogg').split(';')[0];
                    const parts = [
                        { text: 'استمع لرسالة آلاء الصوتية ورد عليها بذكاء وخفة دم.' },
                        { inlineData: { data: buf.toString('base64'), mimeType: mime } }
                    ];
                    const reply = await askGemini(remoteJid, parts, '[رسالة صوتية من آلاء]');
                    await sock.sendMessage(remoteJid, { text: reply }, { quoted: msg });
                    await sock.sendPresenceUpdate('paused', remoteJid);
                    continue;
                }

                if (content.imageMessage) {
                    BOT_STATE.messagesCount++;
                    await sock.presenceSubscribe(remoteJid);
                    await sock.sendPresenceUpdate('composing', remoteJid);
                    const buf = await downloadMediaMessage(msg, 'buffer', {}, { logger: pino({ level: 'silent' }) });
                    const mime = content.imageMessage.mimetype || 'image/jpeg';
                    const prompt = text.trim() ? `علّق على الصورة بناءً على كلام آلاء: "${text}"` : 'علّق على الصورة بذكاء وخفة دم.';
                    const parts = [
                        { text: prompt },
                        { inlineData: { data: buf.toString('base64'), mimeType: mime } }
                    ];
                    const reply = await askGemini(remoteJid, parts, `[صورة من آلاء] ${text}`);
                    await sock.sendMessage(remoteJid, { text: reply }, { quoted: msg });
                    await sock.sendPresenceUpdate('paused', remoteJid);
                    continue;
                }

                if (text.trim()) {
                    BOT_STATE.messagesCount++;
                    await sock.presenceSubscribe(remoteJid);
                    await sock.sendPresenceUpdate('composing', remoteJid);
                    const reply = await askGemini(remoteJid, [text.trim()], text.trim());
                    await sock.sendMessage(remoteJid, { text: reply }, { quoted: msg });
                    await sock.sendPresenceUpdate('paused', remoteJid);
                }
            } catch (err) {
                console.error('Msg Error:', err.message);
            }
        }
    });
}

const app = express();
app.get('/', async (req, res) => {
    let body = `<h2 style="color:#facc15;">⏳ جاري التحضير... حدث الصفحة بعد ثوانٍ</h2>`;
    if (BOT_STATE.status === 'qr_ready' && BOT_STATE.qr) {
        const img = await QRCode.toDataURL(BOT_STATE.qr);
        body = `<h3>📱 امسح الكود لربط البوت</h3><img src="${img}" style="width:240px;border-radius:12px;border:5px solid #fff;"/>`;
    } else if (BOT_STATE.status === 'connected') {
        body = `<h2 style="color:#4ade80;">✅ البوت الذكي (صوت + صور + نص) متصل لآلاء! (${BOT_STATE.number})</h2>`;
    }
    res.send(`<!DOCTYPE html><html lang="ar" dir="rtl"><head><meta charset="UTF-8"><meta http-equiv="refresh" content="8"><title>Patrick & Bardock AI</title></head><body style="background:#0f172a;color:#fff;font-family:Tahoma;text-align:center;padding:40px;"><div style="max-width:450px;margin:auto;background:#1e293b;padding:25px;border-radius:16px;"><h1>🎩 مساعد باتريك & باردوك الذكي</h1>${body}<p>الرسائل المعالجة: <b>${BOT_STATE.messagesCount}</b></p></div></body></html>`);
});

app.listen(CONFIG.PORT, () => {
    console.log(`Server running on ${CONFIG.PORT}`);
    startWhatsApp();
});
