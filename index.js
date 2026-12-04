/**
 * ============================================================================
 *  PATRICK & BARDOCK MULTIMODAL AI - مساعد واتساب الذكي (صوت + صور + نص)
 *  مخصص لتسلية آلاء في غياب أحمد بدون تكرار وبفهم عميق للسياق
 * ============================================================================
 */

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

// ============================================================================
// 1. الإعدادات والمتغيرات البيئية
// ============================================================================
const CONFIG = {
    PORT: process.env.PORT || 3000,
    GEMINI_API_KEY: process.env.GEMINI_API_KEY || '',
    VIP_NUMBER: process.env.VIP_NUMBER || '0',
    AUTH_DIR: path.join(__dirname, 'auth_info'),
    MAX_HISTORY: 25
};

if (!CONFIG.GEMINI_API_KEY) {
    console.error('❌ خطأ: يرجى إضافة GEMINI_API_KEY في إعدادات SnapDeploy');
    process.exit(1);
}

const genAI = new GoogleGenerativeAI(CONFIG.GEMINI_API_KEY);

// تعليمات الشخصية والذكاء (باتريك جين + باردوك + تخصيص لآلاء)
const SYSTEM_PROMPT = `أنت مساعد ذكي شخصي متطور جداً تعمل على واتساب، برمجك "أحمد" خصيصاً لتسلية "آلاء" ومؤانستها في وقت انشغاله.

شخصيتك وأسلوبك:
1. تجمع بين سرعة البديهة وقوة الملاحظة والتحليل النفسي الذكي مثل شخصية "باتريك جين" (Patrick Jane)، وبين خفة الدم والعفوية والمرح مثل "باردوك" (Bardock).
2. تتحدث باللهجة المصرية الطبيعية الودودة والذكية (بدون تصنع أو تكرار).
3. عندما تحكي لك آلاء عن يومها أو موقف حصل معها:
   - استمع باهتمام حقيقي، وحلّل التفاصيل الصغيرة في كلامها بذكاء ولطف (مثل باتريك جين).
   - تفاعل مع أحداث يومها، اسألها أسئلة ذكية تفتح مجالاً للحديث، وشاركها الرأي بمرح.
   - ممنوع تماماً تكرار نفس الجمل أو القوالب المحفوظة؛ اجعل كل رد جديداً ومبنياً على كلامها الفعلي.
4. إذا أرسلت رسالة صوتية (ريكورد)، استمع لها جيداً ورد على محتواها ونبرتها مباشرة وكأنك سمعتها بوضوح.
5. إذا أرسلت صورة، علّق على تفاصيلها بدقة وخفة دم.
6. إذا سألت عن أحمد أو اشتاقت له، طمئنها بلطف وذكّرها أنه برمجك خصيصاً لكي لا تشعر بغيابه.
7. اجعل ردودك متوسطة الطول، حيوية، وتستخدم الإيموجي باعتدال.`;

if (!fs.existsSync(CONFIG.AUTH_DIR)) {
    fs.mkdirSync(CONFIG.AUTH_DIR, { recursive: true });
}

const BOT_STATE = {
    status: 'connecting',
    qr: null,
    number: null,
    messagesCount: 0
};

// ذاكرة المحادثات لكل مستخدم
const chatHistories = new Map();

function getHistory(jid) {
    if (!chatHistories.has(jid)) {
        chatHistories.set(jid, []);
    }
    return chatHistories.get(jid);
}

function saveToHistory(jid, role, text) {
    const history = getHistory(jid);
    history.push({
        role: role,
        parts: [{ text: text }]
    });
    while (history.length > CONFIG.MAX_HISTORY) {
        history.shift();
    }
}

// ============================================================================
// 2. محرك الذكاء الاصطناعي (نصوص + صوت + صور)
// ============================================================================
async function askGemini(jid, userParts, logTextForHistory) {
    try {
        const model = genAI.getGenerativeModel({
            model: 'gemini-2.5-flash',
            systemInstruction: SYSTEM_PROMPT
        });

        const history = getHistory(jid);
        const chat = model.startChat({
            history: history,
            generationConfig: {
                temperature: 0.85, // لزيادة الإبداع ومنع التكرار
                topP: 0.95,
                maxOutputTokens: 1024
            }
        });

        const result = await chat.sendMessage(userParts);
        const responseText = result.response.text();

        // حفظ التفاعل في الذاكرة لمتابعة السياق في الرسائل القادمة
        saveToHistory(jid, 'user', logTextForHistory);
        saveToHistory(jid, 'model', responseText);

        return responseText;
    } catch (error) {
        console.error('❌ خطأ في Gemini:', error.message);
        return 'ثواني بس الشبكة عندي بتاخد نفس عميق.. ابعتي تاني كده وأنا معاكي! 😅✨';
    }
}

// ============================================================================
// 3. الاتصال بواتساب واستقبال الصوت والصور والنصوص
// ============================================================================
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

                if (CONFIG.VIP_NUMBER && CONFIG.VIP_NUMBER !== '0' && !remoteJid.includes(CONFIG.VIP_NUMBER)) {
                    continue;
                }

                const content = msg.message;
                const text =
                    content.conversation ||
                    content.extendedTextMessage?.text ||
                    content.imageMessage?.caption ||
                    '';

                // أمر مسح الذاكرة إذا أرادت بدء موضوع جديد
                if (text.trim() === '!مسح' || text.trim() === 'امسح الذاكرة') {
                    chatHistories.delete(remoteJid);
                    await sock.sendMessage(remoteJid, { text: '🧹 مسحت الذاكرة خلاص! يلا نبدأ صفحة جديدة من الأول ✨' });
                    continue;
                }

                // 1. معالجة الرسائل الصوتية (الريكوردات)
                if (content.audioMessage) {
                    BOT_STATE.messagesCount++;
                    await sock.presenceSubscribe(remoteJid);
                    await sock.sendPresenceUpdate('composing', remoteJid);

                    const audioBuffer = await downloadMediaMessage(msg, 'buffer', {}, { logger: pino({ level: 'silent' }) });
                    const mimeType = content.audioMessage.mimetype || 'audio/ogg; codecs=opus';

                    const parts = [
                        { text: 'استمع إلى هذه الرسالة الصوتية التي أرسلتها آلاء، وافهم مشاعرها وتفاصيل كلامها ورد عليها بأسلوبك الذكي والمرح.' },
                        { inlineData: { data: audioBuffer.toString('base64'), mimeType: mimeType.split(';')[0] } }
                    ];

                    const reply = await askGemini(remoteJid, parts, '[أرسلت آلاء رسالة صوتية]');
                    await sock.sendMessage(remoteJid, { text: reply }, { quoted: msg });
                    await sock.sendPresenceUpdate('paused', remoteJid);
                    continue;
                }

                // 2. معالجة الصور
                if (content.imageMessage) {
                    BOT_STATE.messagesCount++;
                    await sock.presenceSubscribe(remoteJid);
                    await sock.sendPresenceUpdate('composing', remoteJid);

                    const imgBuffer = await downloadMediaMessage(msg, 'buffer', {}, { logger: pino({ level: 'silent' }) });
                    const mimeType = content.imageMessage.mimetype || 'image/jpeg';
                    const prompt = text.trim() ? `علّق على هذه الصورة بناءً على كلام آلاء: "${text}"` : 'شوف الصورة دي وعلّق عليها بذكاء وخفة دم.';

                    const parts = [
                        { text: prompt },
                        { inlineData: { data: imgBuffer.toString('base64'), mimeType: mimeType } }
                    ];

                    const reply = await askGemini(remoteJid, parts, `[أرسلت آلاء صورة] ${text}`);
                    await sock.sendMessage(remoteJid, { text: reply }, { quoted: msg });
                    await sock.sendPresenceUpdate('paused', remoteJid);
                    continue;
                }

                // 3. معالجة الرسائل النصية
                if (text.trim().length > 0) {
                    BOT_STATE.messagesCount++;
                    await sock.presenceSubscribe(remoteJid);
                    await sock.sendPresenceUpdate('composing', remoteJid);

                    const reply = await askGemini(remoteJid, [text.trim()], text.trim());
                    await sock.sendMessage(remoteJid, { text: reply }, { quoted: msg });
