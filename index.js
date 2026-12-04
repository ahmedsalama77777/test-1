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
    ALAA_NUMBER: '201505604522',
    AUTH_DIR: path.join(__dirname, 'auth_info'),
    MAX_HISTORY: 25
};

if (!CONFIG.GEMINI_API_KEY) {
    console.error('GEMINI_API_KEY is missing!');
    process.exit(1);
}

const genAI = new GoogleGenerativeAI(CONFIG.GEMINI_API_KEY);

const SYSTEM_PROMPT = `أنت مساعد ذكي شخصي متطور على واتساب، برمجك "أحمد" للرد بذكاء وخفة دم في وقت انشغاله.
1. التمييز الدقيق بين المذكر والمؤنث: حلل صيغة كلام المتحدث، مفرداته، اسم حسابه، ونبرة صوته في الريكوردات. خاطب الشاب بصيغة المذكر (يا صاحبي، منور) والفتاة بصيغة المؤنث بكل ذوق.
2. التمييز بين آلاء وباقي الأشخاص:
   - إذا أخبرك النظام أن المتحدثة هي "آلاء"، فاعلم أنها إنسانة غالية جداً على أحمد وقد برمجك خصيصاً لتسليتها ومؤانستها؛ استمع ليومياتها باهتمام، حلل تفاصيل كلامها بلطف، وطمئنها على أحمد إذا سألت عنه.
   - إذا كان المتحدث شخصاً آخر، رحّب به، أخبره بلطف أن أحمد مشغول حالياً، وتحدث معه بذكاء وخفة دم تناسب طبيعته.
3. الشخصية: اجمع بين قوة الملاحظة والتحليل الذكي مثل "باتريك جين" وخفة الدم والعفوية مثل "باردوك"، وتحدث باللهجة المصرية الطبيعية بدون تكرار.`;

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
        return 'ثواني الشبكة بتاخد نفس عميق.. ابعت تاني كده وأنا معاك! 😅✨';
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

                const content = msg.message;
                const text = content.conversation || content.extendedTextMessage?.text || content.imageMessage?.caption || '';

                if (text.trim() === '!مسح' || text.trim() === 'امسح الذاكرة') {
                    chatHistories.delete(remoteJid);
                    await sock.sendMessage(remoteJid, { text: '🧹 تم مسح الذاكرة! نبدأ صفحة جديدة ✨' });
                    continue;
                }

                const pushName = msg.pushName || 'غير معروف';
                const senderAlt = msg.key.remoteJidAlt || remoteJid;
                const isAlaa = remoteJid.includes(CONFIG.ALAA_NUMBER) || senderAlt.includes(CONFIG.ALAA_NUMBER) || remoteJid.includes('1505604522');

                const contextHint = isAlaa
                    ? `[النظام: المتحدثة الآن هي "آلاء" صاحبة المكانة الخاصة عند أحمد]`
                    : `[النظام: اسم حساب المتحدث "${pushName}" — استنتج جنسه وشخصيته من كلامه ونبرته وخاطبه بالصيغة المناسبة]`;

                if (content.audioMessage) {
                    BOT_STATE.messagesCount++;
                    await sock.presenceSubscribe(remoteJid);
                    await sock.sendPresenceUpdate('composing', remoteJid);
                    const buf = await downloadMediaMessage(msg, 'buffer', {}, { logger: pino({ level: 'silent' }) });
                    const mime = (content.audioMessage.mimetype || 'audio/ogg').split(';')[0];
                    const parts = [
                        { text: `${contextHint}\nاستمع للرسالة الصوتية، حدد هوية المتحدث ونوعه من صوته وكلامه، ورد عليه بذكاء وخفة دم.` },
                        { inlineData: { data: buf.toString('base64'), mimeType: mime } }
                    ];
                    const reply = await askGemini(remoteJid, parts, `${contextHint} [رسالة صوتية]`);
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
                    const prompt = text.trim()
                        ? `${contextHint}\nعلّق على الصورة بناءً على كلام المتحدث: "${text}"`
                        : `${contextHint}\nعلّق على الصورة بذكاء وخفة دم تناسب المتحدث.`;
                    const parts = [
                        { text: prompt },
                        { inlineData: { data: buf.toString('base64'), mimeType: mime } }
                    ];
                    const reply = await askGemini(remoteJid, parts, `${contextHint} [صورة] ${text}`);
                    await sock.sendMessage(remoteJid, { text: reply }, { quoted: msg });
                    await sock.sendPresenceUpdate('paused', remoteJid);
                    continue;
                }

                if (text.trim()) {
                    BOT_STATE.messagesCount++;
                    await sock.presenceSubscribe(remoteJid);
                    await sock.sendPresenceUpdate('composing', remoteJid);
                    const fullPrompt = `${contextHint}\nرسالة المتحدث: ${text.trim()}`;
                    const reply = await askGemini(remoteJid, [fullPrompt], fullPrompt);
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
        body = `<h2 style="color:#4ade80;">✅ البوت الذكي متصل ويعمل بنجاح! (${BOT_STATE.number})</h2>`;
    }
    res.send(`<!DOCTYPE html><html lang="ar" dir="rtl"><head><meta charset="UTF-8"><meta http-equiv="refresh" content="8"><title>Patrick & Bardock AI</title></head><body style="background:#0f172a;color:#fff;font-family:Tahoma;text-align:center;padding:40px;"><div style="max-width:450px;margin:auto;background:#1e293b;padding:25px;border-radius:16px;"><h1>🎩 مساعد باتريك & باردوك الذكي</h1>${body}<p>الرسائل المعالجة: <b>${BOT_STATE.messagesCount}</b></p></div></body></html>`);
});

app.listen(CONFIG.PORT, () => {
    console.log(`Server running on ${CONFIG.PORT}`);
    startWhatsApp();
});
