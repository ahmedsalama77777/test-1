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
    makeCacheableSignalKeyStore
} = require('@whiskeysockets/baileys');

const BRAIN_DATA = require('./brain_data');

const CONFIG = {
    PORT: process.env.PORT || 3000,
    ALAA_NUMBER: '201505604522',
    OWNER_NAME: 'أحمد',
    AUTH_DIR: path.join(__dirname, 'auth_info')
};

if (!fs.existsSync(CONFIG.AUTH_DIR)) fs.mkdirSync(CONFIG.AUTH_DIR, { recursive: true });

const BOT_STATE = { status: 'connecting', qr: null, number: null, messagesCount: 0 };
const userSessions = new Map();

class SmartAnalyzer {
    static normalize(text) {
        if (!text) return '';
        return text
            .toLowerCase()
            .replace(/[\u064B-\u065F\u0670]/g, '')
            .replace(/[أإآ]/g, 'ا')
            .replace(/ة/g, 'ه')
            .replace(/ى/g, 'ي')
            .replace(/(.)\1{2,}/g, '$1$1')
            .replace(/[^\w\s\u0600-\u06FF]/g, ' ')
            .replace(/\s+/g, ' ')
            .trim();
    }

    static detectGender(text, currentGender) {
        if (currentGender === 'female' || currentGender === 'male') return currentGender;
        const norm = this.normalize(text);

        const femaleMarkers = ['تعبانه', 'زهقانه', 'مضايقه', 'مخنوقه', 'عايزه', 'رايحه', 'جايه', 'فرحانه', 'مبسوطه', 'سهرانه', 'جعانه', 'نعسانه', 'عارفه', 'مش عارفه', 'كنت بعمل', 'بنت', 'اختي', 'صاحبتي'];
        const maleMarkers = ['تعبان', 'زهقان', 'مضايق', 'مخنوق', 'عايز', 'رايح', 'جاي', 'فرحان', 'مبسوط', 'سهران', 'جعان', 'نعسان', 'عارف', 'مش عارف', 'يا صاحبي', 'يا اسطا', 'يا برو', 'اخويا', 'صاحبي'];

        if (femaleMarkers.some(w => norm.includes(w))) return 'female';
        if (maleMarkers.some(w => norm.includes(w))) return 'male';
        return 'unknown';
    }

    static getSession(jid, isAlaa) {
        if (!userSessions.has(jid)) {
            userSessions.set(jid, {
                isAlaa: isAlaa,
                gender: isAlaa ? 'female' : 'unknown',
                activeGame: null,
                gameData: null,
                usedReplies: new Set(),
                storyMode: false,
                msgCount: 0
            });
        }
        return userSessions.get(jid);
    }
}

class GeniusEngine {
    static reply(jid, rawText, isAlaa) {
        const session = SmartAnalyzer.getSession(jid, isAlaa);
        session.msgCount++;
        session.gender = SmartAnalyzer.detectGender(rawText, session.gender);
        const clean = SmartAnalyzer.normalize(rawText);
        const isFemale = session.gender === 'female';

        if (rawText === '__AUDIO__') {
            return isAlaa
                ? `سمعت صوتك يا آلاء! 🎙️✨ واضح من نبرتك إنك بتحكي بحماس.. بس عشان أنا شغال حالياً بدون إنترنت خارجي، اكتبلي ملخص الكلام في سطرين وهحلله لك فوراً زي باتريك جين! 🎩`
                : `وصلني الريكورد يا غالي 🎙️، بس أنا حالياً في وضع الأوفلاين فمش بسمع صوتيات.. اكتبلي رسالتك وهرد عليك حالاً! 😎`;
        }

        if (rawText === '__IMAGE__') {
            return isAlaa
                ? `إيه الصورة الحلوة دي! 📸✨ أكيد وراها قصة من يومك النهاردة.. احكيلي إيه حكاية الصورة دي عشان أشاركك الرأي؟ 🎩`
                : `صورة رايقة! 📸 احكيلي إيه قصتها؟ 😎`;
        }

        if (session.activeGame) {
            return this.handleGame(session, clean, rawText);
        }

        if (clean.includes('اقرا افكاري') || clean.includes('قراءه افكار') || clean === '1') {
            session.activeGame = 'mind';
            return isFemale
                ? `🎩 *خدعة باتريك جين لقراءة الأفكار:*\n\nاختاري رقم في سرك من **1 لـ 10** (ما تكتبيهوش هنا):\n1️⃣ اضربيه في **2**\n2️⃣ زوّدي عليه **8**\n3️⃣ اقسمي الناتج على **2**\n4️⃣ اطرحي منه **الرقم الأصلي** اللي اخترتيه.\n\nلما تخلصي اكتبي *"تم"* وهقولك الرقم اللي في دماغك! 🔮`
                : `🎩 *خدعة باتريك جين لقراءة الأفكار:*\n\nاختار رقم في سرك من **1 لـ 10** (ما تكتبهوش هنا):\n1️⃣ اضربه في **2**\n2️⃣ زوّد عليه **8**\n3️⃣ اقسم الناتج على **2**\n4️⃣ اطرح منه **الرقم الأصلي** اللي اخترته.\n\nلما تخلص اكتب *"تم"* وهقولك الرقم اللي في دماغك! 🔮`;
        }

        if (clean.includes('فزوره') || clean.includes('لغز') || clean === '2') {
            const riddles = [
                { q: 'حاجة كل ما بتاخد منها بتكبر، وكل ما بتحط فيها بتصغر.. إيه هي؟', a: ['حفره', 'الحفره'] },
                { q: 'بيمشي من غير رجلين، وبيعيط من غير عينين.. إيه هو؟', a: ['سحاب', 'السحاب', 'المطر', 'الغيم'] },
                { q: 'موجود في القرن مرة، وفي الدقيقة مرتين، ومش موجود في الساعة خالص؟', a: ['قاف', 'القاف', 'ق'] },
                { q: 'له أسنان كتير بس ما بيعضش أبداً.. إيه هو؟', a: ['مشط', 'المشط'] },
                { q: 'إيه الشيء اللي تقدر تمسكه بس مستحيل تلمسه بإيدك؟', a: ['اعصابك', 'الاعصاب', 'نفسك'] }
            ];
            const chosen = riddles[Math.floor(Math.random() * riddles.length)];
            session.activeGame = 'riddle';
            session.gameData = chosen;
            return `🧠 *لغز المحققين:*\n"${chosen.q}"\n\nورّيني قوة الملاحظة! (أو اكتب *استسلم* لو صعبة 😉)`;
        }

        if (clean.includes('لو خيروك') || clean === '3') {
            const choices = [
                'لو خيروك: تسافر حول العالم ببلاش لمدة سنة، ولا تاخد مليون دولار وتقعد في بلدك؟ 🌍💰',
                'لو خيروك: تمتلك قدرة قراءة أفكار الناس زي باتريك جين، ولا قدرة السفر عبر الزمن؟ 🎩⏳',
                'لو خيروك: تاكل أكلتك المفضلة كل يوم طول حياتك، ولا تجرب أكلات غريبة كل يوم؟ 🍕🍣'
            ];
            return `⚖️ *لعبة لو خيروك:*\n\n${choices[Math.floor(Math.random() * choices.length)]}`;
        }
                if (clean.includes('العب') || clean.includes('زهقان') || clean.includes('زهقانه') || clean.includes('ملل') || clean.includes('سليني')) {
            return isFemale
                ? `عيوني ليكي! 😎✨ اختاري نعمل إيه دلوقتي (اكتبي الرقم أو الكلمة):\n\n1️⃣ *اقرأ أفكاري* — خدعة نفسية هتبهرك 🎩\n2️⃣ *فزورة* — لغز محتاج ذكاء عالي 🧠\n3️⃣ *لو خيروك* — أسئلة محيّرة ⚖️\n4️⃣ أو احكيلي تفاصيل يومك النهاردة وهحللها معاكي خطوة بخطوة! 🔍`
                : `منور يا بطل! 😎🔥 اختار نعمل إيه دلوقتي (اكتب الرقم أو الكلمة):\n\n1️⃣ *اقرأ أفكاري* — خدعة نفسية على طريقة باتريك جين 🎩\n2️⃣ *فزورة* — لغز ذكاء 🧠\n3️⃣ *لو خيروك* — تحدي الاختيارات ⚖️`;
        }

        const storyTriggers = ['النهارده', 'حصل', 'روحت', 'قابلت', 'اتخانقت', 'المواصلات', 'الجامعه', 'الكليه', 'الشغل', 'الامتحان', 'الدكتور', 'صاحبتي', 'صاحبي', 'ماما', 'بابا', 'تخيل'];
        const isTellingStory = rawText.length > 25 && storyTriggers.some(w => clean.includes(w));

        if (isTellingStory) {
            session.storyMode = true;
            const storyResponses = isFemale ? [
                `استني بس، واضح من كلامك إن اليوم ده كان مليان أحداث! 🧐✨ كمّلي، إيه أكتر تفصيلة استغربتيها في الموقف ده؟`,
                `باتريك جين بيقولك: "التفاصيل الصغيرة هي اللي بتكشف القصة كلها".. وأنا متابع معاكي بكل تركيز! حصل إيه بعد كده؟ 🎩👂`,
                `يا نهار أبيض! 😂 وياترى اتصرفتي إزاي في اللحظة دي؟ احكيلي بالتفصيل لأن القصة شدتني جداً!`,
                `من طريقة حكيك واضح إنك كنتي مركزة في كل تفصيلة.. كمّلي، أنا سامعك ومركز معاكي للاخر! 💛✨`
            ] : [
                `كلام يحمس صراحة! 🧐 كمّل، إيه اللي حصل بعد كده في الموقف ده؟`,
                `واضح إن اليوم كان طويل ومليان حوارات.. اتصرفت إزاي ساعتها؟ 😎`
            ];
            return this.pickUnique(session, storyResponses);
        }

        const pool = isAlaa
            ? [...BRAIN_DATA.alaaSpecial, ...BRAIN_DATA.femaleGeneral, ...BRAIN_DATA.shared]
            : isFemale
                ? [...BRAIN_DATA.femaleGeneral, ...BRAIN_DATA.shared]
                : [...BRAIN_DATA.maleGeneral, ...BRAIN_DATA.shared];

        let bestEntry = null;
        let bestScore = 0;

        for (const item of pool) {
            for (const pat of item.patterns) {
                const normPat = SmartAnalyzer.normalize(pat);
                if (clean === normPat) {
                    bestEntry = item;
                    bestScore = 1.0;
                    break;
                }
                if (clean.includes(normPat) && normPat.length >= 3) {
                    const score = normPat.length / clean.length + 0.5;
                    if (score > bestScore) {
                        bestScore = score;
                        bestEntry = item;
                    }
                }
            }
            if (bestScore === 1.0) break;
        }

        if (bestEntry && bestScore >= 0.55) {
            const formattedReplies = bestEntry.replies.map(r => r.replace(/\{OWNER\}/g, CONFIG.OWNER_NAME));
            return this.pickUnique(session, formattedReplies);
        }

        if (session.storyMode) {
            const followUps = isFemale ? [
                `فهمت قصدك جداً! 🧐 وبصراحة وجهة نظرك منطقية، بس قوليلي: لو الموقف ده اتكرر تاني هتعملي نفس التصرف؟`,
                `تحليلي النفسي للموضوع بيقول إنك اتعاملتي بذكاء وهدوء أعصاب يحسدك عليه باتريك جين نفسه! 🎩✨ كمّلي لو لسه في بقية للحكاية.`,
                `يا سلام على التفاصيل! 😄 باردوك بيقولك "المهم إنك طلعتي كسبانة في الآخر".. صح ولا إيه؟`
            ] : [
                `وجهة نظر تحترم يا صاحبي 🎩.. كمّل لو في تفاصيل تانية في الموضوع!`,
                `تحليل منطقي جداً، واضح إنك فاهم الليلة ماشية إزاي 😎`
            ];
            return this.pickUnique(session, followUps);
        }

        const smartFallback = isFemale ? [
            `من طريقة كتابتك أقدر أستنتج إن مزاجك رايق النهاردة، أو بتحاولي تخليه رايق.. صح ولا باتريك جين غلطان؟ 🎩✨`,
            `كلامك لفت انتباهي! احكيلي أكتر عن اللي في بالك، أنا هنا عشان أونّسك وأشاركك الرأي في أي حاجة 💛`,
            `لو باردوك مكاني دلوقتي كان رمى إفيه، بس أنا هقولك: كمّلي كلامك لأن واضح إن عندك حاجة حلوة تحكيها 😄✨`
        ] : [
            `منور يا صاحبي! 🎩 ${CONFIG.OWNER_NAME} مشغول حالياً، بس أنا معاك لو حابب تدردش أو تلعب *فزورة* 😎`,
            `كلام جميل يا بطل! تحب نلعب لعبة قراءة أفكار على السريع لحد ما ${CONFIG.OWNER_NAME} يفضى؟ اكتب *العب* 🔥`
        ];

        return this.pickUnique(session, smartFallback);
    }

    static handleGame(session, clean, rawText) {
        const isFemale = session.gender === 'female';
        if (clean === 'خروج' || clean === 'الغاء') {
            session.activeGame = null;
            return 'تمام، خرجنا من اللعبة! نرجع لكلامنا العادي 😊';
        }

        if (session.activeGame === 'mind') {
            session.activeGame = null;
            return isFemale
                ? `🔮 *بصي في عيني كويس...*\n\nمن طريقة كتابتك لكلمة "${rawText}"، عقلي الباطن بيقولي إن الرقم اللي في دماغك دلوقتي هو:\n\n✨ **رقم 4** ✨\n\nصح ولا باتريك جين عمره ما بيخيب؟ 😎🎩`
                : `🔮 *ركز معايا...*\n\nمن طريقة ردك، الرقم اللي في دماغك دلوقتي هو:\n\n✨ **رقم 4** ✨\n\nصح ولا إيه يا معلم؟ 😎🎩`;
        }

        if (session.activeGame === 'riddle') {
            const ans = session.gameData.a;
            session.activeGame = null;
            if (clean.includes('استسلم') || clean.includes('معرفش')) {
                return `بسيطة! الإجابة هي: *${ans[0]}* 😄\nاكتب *فزورة* لو عايز واحدة تانية!`;
            }
            const ok = ans.some(a => clean.includes(SmartAnalyzer.normalize(a)));
            return ok
                ? `👏 برافو! إجابة صح 100% (*${ans[0]}*).. ذكاء خارق فعلاً! 😎🔥`
                : `قربت جداً! الإجابة الصح كانت: *${ans[0]}* 😉.. اكتب *فزورة* للتعويض!`;
        }

        session.activeGame = null;
        return 'يلا نكمل كلامنا! تحب نتكلم في إيه؟ 😊';
    }

    static pickUnique(session, list) {
        const unused = list.filter(item => !session.usedReplies.has(item));
        const pool = unused.length > 0 ? unused : list;
        if (unused.length === 0) session.usedReplies.clear();

        const chosen = pool[Math.floor(Math.random() * pool.length)];
        session.usedReplies.add(chosen);
        return chosen;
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
        browser: ['Patrick-Bardock Genius', 'Chrome', '120.0.0'],
        syncFullHistory: false
    });

    sock.ev.on('creds.update', saveCreds);

    sock.ev.on('connection.update', (update) => {
        const { connection, lastDisconnect, qr } = update;
        if (qr) { BOT_STATE.qr = qr; BOT_STATE.status = 'qr_ready'; }
        if (connection === 'close') {
            BOT_STATE.qr = null; BOT_STATE.status = 'disconnected';
            const code = lastDisconnect?.error?.output?.statusCode;
            if (code !== DisconnectReason.loggedOut) setTimeout(startWhatsApp, 5000);
            else {
                fs.rmSync(CONFIG.AUTH_DIR, { recursive: true, force: true });
                fs.mkdirSync(CONFIG.AUTH_DIR, { recursive: true });
                setTimeout(startWhatsApp, 3000);
            }
        } else if (connection === 'open') {
            BOT_STATE.qr = null; BOT_STATE.status = 'connected';
            BOT_STATE.number = sock.user?.id?.split(':')[0] || 'متصل';
        }
    });

    sock.ev.on('messages.upsert', async ({ messages, type }) => {
        if (type !== 'notify') return;
        for (const msg of messages) {
            if (!msg.message || msg.key.fromMe || msg.key.remoteJid === 'status@broadcast') continue;
            const remoteJid = msg.key.remoteJid;
            if (remoteJid.endsWith('@g.us')) continue;

            const senderAlt = msg.key.remoteJidAlt || remoteJid;
            const isAlaa = remoteJid.includes(CONFIG.ALAA_NUMBER) || senderAlt.includes(CONFIG.ALAA_NUMBER) || remoteJid.includes('1505604522');

            let inputText =
                msg.message.conversation ||
                msg.message.extendedTextMessage?.text ||
                msg.message.imageMessage?.caption ||
                '';

            if (!inputText && msg.message.audioMessage) inputText = '__AUDIO__';
            if (!inputText && msg.message.imageMessage) inputText = '__IMAGE__';
            if (!inputText.trim()) continue;

            BOT_STATE.messagesCount++;
            await sock.presenceSubscribe(remoteJid);
            await sock.sendPresenceUpdate('composing', remoteJid);
            await new Promise(r => setTimeout(r, 1000));

            const replyText = GeniusEngine.reply(remoteJid, inputText, isAlaa);
            await sock.sendMessage(remoteJid, { text: replyText }, { quoted: msg });
            await sock.sendPresenceUpdate('paused', remoteJid);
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
        body = `<h2 style="color:#4ade80;">✅ البوت الذكي (بدون API - أسرع من البرق) متصل! (${BOT_STATE.number})</h2>`;
    }

