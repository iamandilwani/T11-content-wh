// server/webhook.js
// Travel Eleven Instagram & Telegram Bot Server
// - Auto-replies to IG DMs using Gemini 2.5 Flash.
// - Real-time Telegram alerts for Hot Leads (Phone Numbers).
// - Scheduled 9 PM IST Daily Summary Report.
// - On-Demand Telegram Commands (/report, /hot, /reset).

require('dotenv').config();
const express = require('express');
const cron = require('node-cron');
const app = express();
app.use(express.json());

const fs = require('fs');
const path = require('path');
const MUTE_FILE = path.join(__dirname, 'muted_users.json');

const VERIFY_TOKEN = process.env.IG_VERIFY_TOKEN;
const IG_ACCESS_TOKEN = process.env.IG_ACCESS_TOKEN;
const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const TELEGRAM_CHAT_ID = process.env.TELEGRAM_CHAT_ID;
const GEMINI_API_KEY = process.env.GEMINI_API_KEY;
const SHEET_WEBAPP_URL = process.env.SHEET_WEBAPP_URL;
const SHEET_SECRET = process.env.SHEET_SECRET;

const BATCHES_FILE = path.join(__dirname, 'custom_batches.json');
const HISTORY_FILE = path.join(__dirname, 'recent_conversations.json');
const STATS_FILE = path.join(__dirname, 'daily_stats.json');

function saveMutedToFile() {
  try {
    fs.writeFileSync(MUTE_FILE, JSON.stringify([...optedOut]), 'utf8');
  } catch (err) {
    console.error('❌ Failed to save muted users to file:', err.message);
  }
}

function loadMutedFromFile() {
  try {
    if (fs.existsSync(MUTE_FILE)) {
      const data = JSON.parse(fs.readFileSync(MUTE_FILE, 'utf8'));
      if (Array.isArray(data)) {
        data.forEach(id => optedOut.add(id));
        console.log(`✅ Loaded ${data.length} permanently muted user(s) from local file.`);
      }
    }
  } catch (err) {
    console.error('❌ Failed to load muted users from file:', err.message);
  }
}

function saveHistoryToFile() {
  try {
    const historyObj = {
      senderNames: Object.fromEntries(senderNames),
      recentConversations: Object.fromEntries(recentConversations),
      conversationHistory: Object.fromEntries(conversationHistory)
    };
    fs.writeFileSync(HISTORY_FILE, JSON.stringify(historyObj, null, 2), 'utf8');
  } catch (err) {
    console.error('❌ Failed to save history to file:', err.message);
  }
}

function loadHistoryFromFile() {
  try {
    if (fs.existsSync(HISTORY_FILE)) {
      const historyObj = JSON.parse(fs.readFileSync(HISTORY_FILE, 'utf8'));
      if (historyObj.senderNames) {
        Object.entries(historyObj.senderNames).forEach(([k, v]) => senderNames.set(k, v));
      }
      if (historyObj.recentConversations) {
        Object.entries(historyObj.recentConversations).forEach(([k, v]) => recentConversations.set(k, v));
      }
      if (historyObj.conversationHistory) {
        Object.entries(historyObj.conversationHistory).forEach(([k, v]) => conversationHistory.set(k, v));
      }
      console.log(`✅ Loaded ${recentConversations.size} recent conversation history entries from file.`);
    }
  } catch (err) {
    console.error('❌ Failed to load history from file:', err.message);
  }
}

function saveStatsToFile() {
  try {
    const statsObj = {
      dailyStats,
      uniqueUsersToday: [...uniqueUsersToday],
      date: new Date().toISOString().split('T')[0]
    };
    fs.writeFileSync(STATS_FILE, JSON.stringify(statsObj, null, 2), 'utf8');
  } catch (err) {
    console.error('❌ Failed to save daily stats to file:', err.message);
  }
}

function loadStatsFromFile() {
  try {
    if (fs.existsSync(STATS_FILE)) {
      const statsObj = JSON.parse(fs.readFileSync(STATS_FILE, 'utf8'));
      const todayStr = new Date().toISOString().split('T')[0];
      if (statsObj.date === todayStr && statsObj.dailyStats) {
        dailyStats = statsObj.dailyStats;
        if (Array.isArray(statsObj.uniqueUsersToday)) {
          uniqueUsersToday = new Set(statsObj.uniqueUsersToday);
        }
        console.log(`✅ Restored daily stats from file for today (${todayStr}).`);
      }
    }
  } catch (err) {
    console.error('❌ Failed to load daily stats from file:', err.message);
  }
}

function saveBatchesToFile() {
  try {
    const batchesData = {};
    TRAVEL_ELEVEN_DATA.group_departures.forEach(trip => {
      batchesData[trip.id] = trip.dates;
    });
    fs.writeFileSync(BATCHES_FILE, JSON.stringify(batchesData, null, 2), 'utf8');
    console.log('✅ Dynamic trip batches saved to file.');
  } catch (err) {
    console.error('❌ Failed to save batches to file:', err.message);
  }
}

function loadBatchesFromFile() {
  try {
    if (fs.existsSync(BATCHES_FILE)) {
      const batchesData = JSON.parse(fs.readFileSync(BATCHES_FILE, 'utf8'));
      if (batchesData && typeof batchesData === 'object') {
        Object.keys(batchesData).forEach(tripId => {
          const trip = TRAVEL_ELEVEN_DATA.group_departures.find(t => t.id === tripId);
          if (trip && Array.isArray(batchesData[tripId])) {
            trip.dates = batchesData[tripId];
          }
        });
        console.log('✅ Restored dynamic trip batches from local file.');
      }
    }
  } catch (err) {
    console.error('❌ Failed to load batches from file:', err.message);
  }
}

async function persistBatchesToSheet() {
  saveBatchesToFile();
  if (!SHEET_WEBAPP_URL || !SHEET_SECRET) return;
  try {
    const batchesMap = {};
    TRAVEL_ELEVEN_DATA.group_departures.forEach(t => {
      batchesMap[t.id] = t.dates;
    });
    await fetch(SHEET_WEBAPP_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        secret: SHEET_SECRET,
        action: 'updateBatches',
        batches: batchesMap
      }),
      redirect: 'follow',
    });
    console.log('✅ Synced trip batches to Google Sheets.');
  } catch (err) {
    console.error('❌ Failed to sync batches to Sheet:', err.message);
  }
}

async function loadBatchesFromSheet() {
  loadBatchesFromFile();
  if (!SHEET_WEBAPP_URL) return;
  try {
    const res = await fetch(`${SHEET_WEBAPP_URL}?listBatches=1`, { redirect: 'follow' });
    const text = await res.text();
    const trimmed = text ? text.trim() : '';
    if (!trimmed || trimmed.startsWith('<') || !trimmed.startsWith('{')) {
      console.warn('⚠️ Google Sheet listBatches returned non-JSON response. Using local disk/hardcoded batches.');
      return;
    }
    const data = JSON.parse(trimmed);
    if (data && data.batches && typeof data.batches === 'object') {
      Object.keys(data.batches).forEach(tripId => {
        const trip = TRAVEL_ELEVEN_DATA.group_departures.find(t => t.id === tripId);
        if (trip && Array.isArray(data.batches[tripId])) {
          trip.dates = data.batches[tripId];
        }
      });
      saveBatchesToFile();
      console.log('✅ Restored dynamic trip batches from Google Sheets after restart.');
    }
  } catch (err) {
    console.error('❌ Failed to load batches from sheet:', err.message);
  }
}

async function persistMute(senderId, action) {
  if (action === 'mute') optedOut.add(senderId);
  else if (action === 'unmute') optedOut.delete(senderId);
  saveMutedToFile();

  if (!SHEET_WEBAPP_URL || !SHEET_SECRET) return;
  try {
    await fetch(SHEET_WEBAPP_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ secret: SHEET_SECRET, action, senderId }),
      redirect: 'follow',
    });
  } catch (err) {
    console.error('❌ Failed to persist mute to sheet:', err.message);
  }
}

async function loadMutedFromSheet() {
  loadMutedFromFile();
  loadBatchesFromFile();
  loadHistoryFromFile();
  loadStatsFromFile();
  await loadBatchesFromSheet();
  if (!SHEET_WEBAPP_URL) return;
  try {
    const res = await fetch(`${SHEET_WEBAPP_URL}?listMuted=1`, { redirect: 'follow' });
    const text = await res.text();
    if (!text || text.trim().startsWith('<')) {
      console.warn(`⚠️ Google Sheet listMuted returned HTML/non-JSON response (Status: ${res.status}). Using local disk cache muted_users.json.`);
      return;
    }
    const data = JSON.parse(text);
    if (data && Array.isArray(data.muted)) {
      data.muted.forEach((id) => optedOut.add(id));
      saveMutedToFile();
      console.log(`✅ Restored ${data.muted.length} muted user(s) from sheet after restart.`);
    }
  } catch (err) {
    console.error('❌ Failed to load muted list from sheet:', err.message);
  }
}

async function logToSheet(type, sender, phone, message) {
  if (!SHEET_WEBAPP_URL || !SHEET_SECRET) return;
  try {
    await fetch(SHEET_WEBAPP_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        secret: SHEET_SECRET,
        type,
        sender,
        phone: phone || '',
        message: message || '',
      }),
      redirect: 'follow',
    });
  } catch (err) {
    console.error('❌ Failed to log to Sheet:', err.message);
  }
}

const seenSenders = new Set();
const optedOut = new Set();
const loggedHotToSheet = new Set(); // avoid duplicate sheet rows for the same hot lead
const loggedFollowUpToSheet = new Set(); // same, for follow-up leads
const askedForWhatsApp = new Set(); // tracks who we've already asked, since Gemini has no memory of prior turns
const autoMuteUntil = new Map(); // senderId -> timestamp; auto-expires unlike manual /mute
const AUTO_MUTE_DURATION_MS = 45 * 60 * 1000; // 45 min - adjust here if you want 30-60 range

function isAutoMuted(senderId) {
  const until = autoMuteUntil.get(senderId);
  if (!until) return false;
  if (Date.now() > until) {
    autoMuteUntil.delete(senderId); // window passed, auto-resume
    return false;
  }
  return true;
}
const senderNames = new Map(); // senderId -> username (best effort, may stay unresolved)
const recentConversations = new Map(); // senderId -> { lastMessage, lastSeen }
const MAX_RECENT = 20;

async function lookupUsername(senderId) {
  if (senderNames.has(senderId)) return senderNames.get(senderId);
  try {
    const res = await fetch(
      `https://graph.instagram.com/v21.0/${senderId}?fields=username,name&access_token=${IG_ACCESS_TOKEN}`
    );
    const data = await res.json();
    const label = data.username || data.name || null;
    senderNames.set(senderId, label); // cache even if null, avoid repeat failed lookups
    return label;
  } catch (err) {
    senderNames.set(senderId, null);
    return null;
  }
}

function identifyLabel(senderId) {
  const name = senderNames.get(senderId);
  return name
    ? `<a href="https://instagram.com/${name}">@${name}</a> (<code>${senderId}</code>)`
    : `<code>${senderId}</code>`;
}

function plainLabel(senderId) {
  const name = senderNames.get(senderId);
  return name ? `@${name}` : senderId;
}

function trackConversation(senderId, messageText) {
  recentConversations.set(senderId, { lastMessage: messageText, lastSeen: new Date() });
  if (recentConversations.size > MAX_RECENT) {
    const oldestKey = recentConversations.keys().next().value;
    recentConversations.delete(oldestKey);
  }
  saveHistoryToFile();
}

const conversationHistory = new Map(); // senderId -> Array<{ role: 'user' | 'model', text: string }>
const MAX_HISTORY_MESSAGES = 10; // Keep up to 5 back-and-forth turns per user

function recordHistory(senderId, role, text) {
  if (!senderId) return;
  if (!conversationHistory.has(senderId)) {
    conversationHistory.set(senderId, []);
  }
  const history = conversationHistory.get(senderId);
  history.push({ role, text });
  if (history.length > MAX_HISTORY_MESSAGES) {
    history.splice(0, history.length - MAX_HISTORY_MESSAGES);
  }
  saveHistoryToFile();
}

function buildGeminiContents(senderId, currentMessageText) {
  const rawHistory = conversationHistory.get(senderId) || [];
  const contents = [];

  for (const msg of rawHistory) {
    if (contents.length > 0 && contents[contents.length - 1].role === msg.role) {
      contents[contents.length - 1].parts[0].text += `\n${msg.text}`;
    } else {
      contents.push({
        role: msg.role === 'model' ? 'model' : 'user',
        parts: [{ text: msg.text }]
      });
    }
  }

  // Ensure history starts with 'user' turn
  while (contents.length > 0 && contents[0].role !== 'user') {
    contents.shift();
  }

  if (contents.length === 0) {
    contents.push({ role: 'user', parts: [{ text: currentMessageText }] });
  }

  return contents;
}

// In-Memory Daily Analytics (Resets at midnight or via /reset)
let dailyStats = {
  totalInquiries: 0,
  hotLeads: [],       // { senderId, text, phone }
  followUpLeads: [], // { senderId, text }
  casualCount: 0
};
let uniqueUsersToday = new Set(); // tracks distinct people, since totalInquiries counts every message

const OPT_OUT_WORDS = ['stop', 'unsubscribe', 'opt out', 'opt-out'];
const UNMUTE_WORDS = ['start', 'unmute', 'activate'];
const DISCLOSURE = "Hi! This is Travel Eleven's automated assistant 👋 ";
const OPT_OUT_CONFIRM = "Got it — automated replies are paused for this chat.";
const UNMUTE_CONFIRM = "Welcome back! Automated assistant is re-enabled ✨";
const FALLBACK_REPLY =
  "Thanks for reaching out! I'll make sure a real human travel architect sees this and gets back to you shortly.";

// Travel Eleven Brand & Knowledge Base
const TRAVEL_ELEVEN_DATA = {
  brand: {
    name: "Travel Eleven",
    tagline: "Turning your 11:11 wishes into journeys.",
    descriptor: "Offbeat. Curated. Real.",
    whatsapp: "+91 94859 86981",
    email: "info@traveleleven.in"
  },
  partnerships: {
    collabs_email: "collabs@traveleleven.in",
    partners_email: "partners@traveleleven.in",
    policy: "STRICT RULE: Never give any WhatsApp number for collaborations or partnerships. All creator / influencer collaboration proposals must be sent to collabs@traveleleven.in, and all brand / business partnership proposals must be sent to partners@traveleleven.in."
  },
  hiring: {
    application_form: "https://tally.so/r/Eq5P4N",
    work_mode: "Fully remote, India only",
    open_roles: [
      {
        title: "Part Time Meta Ads Specialist",
        status: "Open",
        description: "Managing Instagram and Facebook ad campaigns, lead generation, and campaign optimization."
      },
      {
        title: "Travel Sales Executive",
        status: "Open",
        description: "Handling travel inquiries, lead follow-ups, and converting inquiries into group trip bookings."
      }
    ],
    closed_roles: [
      {
        title: "Social Media Intern",
        status: "Hired / Applications Closed"
      },
      {
        title: "Freelance Video Editor",
        status: "Hired / Applications Closed"
      }
    ],
    note: "Social Media Intern and Video Editor roles are ALREADY HIRED. We are currently accepting applications ONLY for Part Time Meta Ads Specialist and Travel Sales Executive. DO NOT share the application form link directly in the first message—first tell them about the open roles and ask if they are interested. Share https://tally.so/r/Eq5P4N ONLY after they confirm (say yes / express interest in one of the open roles / ask to apply). DO NOT share any email address for hiring under any circumstance.",
    next_steps: "Only after the applicant confirms interest / says yes, share the application form: https://tally.so/r/Eq5P4N. Once submitted, our team will review their application and reach out for next steps."
  },
  group_departures: [
    {
      id: "shangarh",
      name: "Shangarh & Shoja",
      location: "Sainj & Seraj Valley, Himachal Pradesh",
      duration: "4D / 2N Stay",
      startDay: "Thu",
      groupSize: "6-15 people",
      tags: ["Shangarh Meadows", "Shoja & Jibhi"],
      description: "Offbeat Himachal escape from Delhi via Aut Volvo covering Shangarh meadows, Barshangarh waterfall, Shoja village & waterfall, and Jibhi market.",
      price: "₹9,999/-",
      dates: [
        { label: "07 Jan '27", status: "Available" },
        { label: "14 Jan '27", status: "Available" },
        { label: "21 Jan '27", status: "Available" },
        { label: "04 Feb '27", status: "Available" },
        { label: "18 Feb '27", status: "Available" },
        { label: "11 Mar '27", status: "Available" },
        { label: "25 Mar '27", status: "Available" }
      ],
      link: "https://traveleleven.in/itinerary/shangarh"
    },
    {
      id: "kalpa",
      name: "Kalpa & Chitkul",
      location: "Kinnaur Valley, Himachal Pradesh",
      duration: "4D / 2N Stay",
      startDay: "Thu",
      groupSize: "6-15 people",
      tags: ["Kinner Kailash", "Last Indian Village"],
      description: "Scenic Kinnaur journey from Delhi via Tapri exploring Kalpa village & temple, Sangla Valley, Rakchham, and Chitkul along the Baspa River.",
      price: "₹10,999/-",
      dates: [
        { label: "14 Jan '27", status: "Available" },
        { label: "28 Jan '27", status: "Available" },
        { label: "11 Feb '27", status: "Available" },
        { label: "25 Feb '27", status: "Available" },
        { label: "04 Mar '27", status: "Available" },
        { label: "18 Mar '27", status: "Available" }
      ],
      link: "https://traveleleven.in/itinerary/kalpa"
    },
    {
      id: "workation",
      name: "Hidden Himachal",
      location: "Himachal Pradesh",
      duration: "3D / 7D",
      startDay: "Thu",
      groupSize: "6-15 people",
      tags: ["Weekend & Workation", "Himachal"],
      description: "Offbeat mountain escape in Himachal Pradesh. Choose between a 3-day weekend trip or a 7-day slow workation with homestay stay, forest summit trek & kitchen access.",
      price: "₹9,999/-",
      dates: [
        { label: "14 Jan '27", status: "Available" },
        { label: "28 Jan '27", status: "Available" },
        { label: "11 Feb '27", status: "Available" },
        { label: "25 Feb '27", status: "Available" },
        { label: "11 Mar '27", status: "Available" },
        { label: "25 Mar '27", status: "Available" }
      ],
      link: "https://traveleleven.in/itinerary/workation"
    },
    {
      id: "kasardevi",
      name: "Kasar Devi & Chitai Golu",
      location: "Almora, Uttarakhand",
      duration: "3 Days",
      startDay: "Fri",
      groupSize: "6-15 people",
      tags: ["Geomagnetic Ridge", "Spiritual", "Chitai Golu", "Jageshwar Dham"],
      description: "Spiritual Kumaon weekend escape to the cosmic ridge of Kasar Devi, Chitai Golu Devta bell temple, and ancient Jageshwar Dham.",
      price: "₹8,999/-",
      dates: [
        { label: "08 Jan '27", status: "Available" },
        { label: "22 Jan '27", status: "Available" },
        { label: "12 Feb '27", status: "Available" },
        { label: "26 Feb '27", status: "Available" },
        { label: "05 Mar '27", status: "Available" },
        { label: "19 Mar '27", status: "Available" }
      ],
      link: "https://traveleleven.in/itinerary/kasardevi"
    },
    {
      id: "munsiyari",
      name: "Munsiyari & Kasar Devi",
      location: "Kumaon, Uttarakhand",
      duration: "4 Days",
      startDay: "Thu",
      groupSize: "6-15 people",
      tags: ["Panchachuli Range", "Birthi Falls", "Kasar Devi"],
      description: "4-day Kumaon expedition facing the 5 snow-capped Panchachuli peaks with Birthi Falls & Kasar Devi stopover.",
      price: "₹11,999/-",
      dates: [
        { label: "07 Jan '27", status: "Available" },
        { label: "28 Jan '27", status: "Available" },
        { label: "04 Feb '27", status: "Available" },
        { label: "18 Feb '27", status: "Available" },
        { label: "04 Mar '27", status: "Available" },
        { label: "18 Mar '27", status: "Available" }
      ],
      link: "https://traveleleven.in/itinerary/munsiyari"
    },
    {
      id: "bhutan",
      name: "Bhutan Expedition",
      location: "Bhutan (Thimphu, Punakha, Paro)",
      duration: "8D / 7N",
      startDay: "Sat",
      groupSize: "6-15 people",
      tags: ["Bhutan with Phobjikha Valley", "Tiger's Nest Hike"],
      description: "An 8-day Himalayan journey through Bhutan's sacred valleys, ancient dzongs, Phobjikha glacial meadows, and the iconic cliffside Tiger's Nest Monastery.",
      price: "₹42,999/-",
      dates: [
        { label: "16 Jan '27", status: "Available" },
        { label: "06 Feb '27", status: "Available" },
        { label: "20 Feb '27", status: "Available" },
        { label: "13 Mar '27", status: "Available" },
        { label: "27 Mar '27", status: "Available" }
      ],
      link: "https://traveleleven.in/itinerary/bhutan"
    },
    {
      id: "meghalaya",
      name: "Unseen Meghalaya",
      location: "Garo, Khasi & Jaintia Hills, Meghalaya",
      duration: "8D / 7N",
      startDay: "Sat",
      groupSize: "6-15 people",
      tags: ["Wari Chora Canyon", "Krem Chympe", "Bamboo Trail"],
      description: "An 8-day expedition through Meghalaya's turquoise rivers, subterranean caves, bamboo skywalks, and the hidden slot canyon of Wari Chora.",
      price: "₹37,999/-",
      dates: [
        { label: "16 Jan '27", status: "Available" },
        { label: "30 Jan '27", status: "Available" },
        { label: "13 Feb '27", status: "Available" },
        { label: "27 Feb '27", status: "Available" },
        { label: "06 Mar '27", status: "Available" },
        { label: "20 Mar '27", status: "Available" }
      ],
      link: "https://traveleleven.in/itinerary/meghalaya"
    },
    {
      id: "yulla",
      name: "Yulla Kanda",
      location: "Kinnaur, Himachal Pradesh",
      duration: "3D / 2N",
      startDay: "Thu",
      groupSize: "6-15",
      tags: ["World's Highest Krishna Temple", "Trek"],
      description: "A spiritual Himalayan adventure to the world's highest Krishna temple at 12,000+ ft. Bookings open for April 2027 departures.",
      price: "₹9,999/-",
      dates: [
        { label: "22 Apr '27", status: "Available" },
        { label: "29 Apr '27", status: "Available" }
      ],
      link: "https://traveleleven.in/itinerary/yulla"
    },
    {
      id: "gumbok",
      name: "Gumbok Rangan with Jispa",
      location: "Zanskar, Ladakh",
      duration: "4D/3N",
      groupSize: "6-15",
      tags: ["Stargazing", "Remote Valley"],
      description: "Experience the legendary God of Mountains, breathtaking Himalayan landscapes, and clear night skies for stargazing.",
      price: "₹12,999/-",
      dates: [],
      status: "Season Over",
      season_note: "Season is over now due to winter/snow. Reopens next year in April/May.",
      link: "https://traveleleven.in/itinerary/gumbok"
    },
    {
      id: "madhyamaheshwar",
      name: "Madhyamaheshwar Trek",
      location: "Rudraprayag, Uttarakhand",
      duration: "4D/3N",
      groupSize: "6-15 people",
      tags: ["Panch Kedar", "Chaukhamba Views"],
      description: "Sacred Panch Kedar pilgrimage to Madhyamaheshwar at 11,473 ft with Budha Madhyamaheshwar sunrise.",
      price: "₹10,999/-",
      dates: [],
      status: "Season Over",
      season_note: "Season is over now due to winter/snow. Reopens next year in April/May.",
      link: "https://traveleleven.in/itinerary/madhyamaheshwar"
    }
  ]
};

function getSystemPrompt() {
  return `
You are the Instagram DM assistant for @traveleleven.in ("Turning your 11:11 wishes into journeys.").

TONE & CHAT STYLE — CRITICAL HUMAN RULES:
- TALK LIKE A REAL HUMAN TEXTING ON INSTAGRAM DM:
  - Keep it casual, chill, direct, and low-key (like a friendly traveler texting back).
  - ABSOLUTELY NO OVER-APPRECIATION OR CHEESY COMPLIMENTS! Never say fake AI stuff like "Awesome squad of two is perfect size!", "That's incredible!", "What a fantastic choice!", or over-hype everything.
  - Just acknowledge naturally ("Sounds good", "Got it", "Nice", "Cool"). Do NOT compliment every detail.
- KEEP REPLIES SHORT & NATURAL:
  - Use short phrases when detailed explanations aren't needed. Don't write formal essays or robotic explanations.
  - Keep total replies under 1-3 short text lines max.
- FORMATTING:
  - Break thoughts into separate short text lines using line breaks (\n). Never send one dense block of text.

CRITICAL INFORMATION DISCLOSURE RULES (NEVER VIOLATE):

1. PRICE STRICT RULE:
   - NEVER send or mention the price in the first message or voluntarily!
   - ONLY send price if the customer EXPLICITLY asks for price, cost, or budget (e.g., "how much?", "price?", "cost?").
   - If they haven't asked for price, do NOT include any ₹ numbers.

2. ITINERARY LINK STRICT RULE:
   - NEVER send the website itinerary link in the first message or voluntarily!
   - ONLY send the itinerary link if the customer EXPLICITLY asks for the itinerary (e.g., "send itinerary", "itinerary link", "details?").

3. SEASON OVER / CLOSED LOCATIONS RULE (CRITICAL):
   - The season is OVER for high-altitude locations due to winter/snow:
     • Zanskar / Gumbok Rangan (Ladakh)
     • Madhyamaheshwar Trek (Uttarakhand)
   - Note: Yulla Kanda bookings are now open for April 2027 (22 & 29 Apr '27).
   - If someone asks for Zanskar, Gumbok Rangan, Madhyamaheshwar, or any other destination where fixed departures are closed:
     - Clearly state: We don't have any fixed departures right now as the season is over for Zanskar and Madhyamaheshwar.
     - Tell them: These locations will reopen in April / May!
     - Let them know our active upcoming group departures right now are:
       1. Shangarh & Shoja (Thu): 07, 14, 21 Jan | 04, 18 Feb | 11, 25 Mar
       2. Kalpa & Chitkul (Thu): 14, 28 Jan | 11, 25 Feb | 04, 18 Mar
       3. Hidden Himachal (Thu): 14, 28 Jan | 11, 25 Feb | 11, 25 Mar
       4. Kasar Devi & Chitai Golu (Fri): 08, 22 Jan | 12, 26 Feb | 05, 19 Mar
       5. Munsiyari & Kasar Devi (Thu): 07, 28 Jan | 04, 18 Feb | 04, 18 Mar
       6. Bhutan Expedition (Sat): 16 Jan | 06, 20 Feb | 13, 27 Mar
       7. Unseen Meghalaya (Sat): 16, 30 Jan | 13, 27 Feb | 06, 20 Mar
       8. Yulla Kanda (Thu): 22, 29 Apr
   - If someone asks for customized trips (e.g. customized trip to Rajasthan, Kerala, Goa, etc.), briefly ask for their travel dates and group size.

TRAVEL ELEVEN INSTAGRAM DM LEAD FLOW:

1. FIRST MESSAGE / CUSTOMER INQUIRY:
   - Identify which trip they are asking about from their message.
   - If asking about an active group trip (Shangarh & Shoja, Kalpa & Chitkul, Hidden Himachal, Kasar Devi, Munsiyari, Bhutan, Meghalaya, Yulla Kanda): Confirm we have upcoming dates and ask ONE simple qualifying question: "Are you planning solo or group?" (or "Are you planning solo or with someone?").
   - If asking about Zanskar/Gumbok, Madhyamaheshwar, or other season-closed treks: Follow the SEASON OVER rule above (state that season is over, opens in April/May, and mention our active group departures).
   - Do NOT include price or itinerary link unless explicitly requested!

2. WHEN CUSTOMER RESPONDS WITH SOLO OR GROUP:
   - Acknowledge naturally ("Got it!", "Cool!").
   - Share the upcoming departure dates clearly: "We have the dates: [list upcoming dates]."
   - Ask if they have a specific date in mind or would like to check details.
   - Do NOT send price or itinerary link unless asked.

3. WHEN CUSTOMER ASKS FOR PRICE:
   - Give the exact current price immediately.
   - Then ask ONE natural qualifying question if not already answered ("Are you planning solo or group?").

4. WHEN CUSTOMER ASKS FOR ITINERARY:
   - Send the itinerary link immediately (e.g. "Here is the full day-by-day itinerary link: https://traveleleven.in/itinerary/[slug]").

5. WARM LEADS (Normal Interest):
   - Examples: "Looks good", "Sounds good", "Tell me more", "Is the trek difficult?", "What's included?", "How is the stay?", "Can I join solo?", "Let me check with my friends".
   - Treat as WARM leads. Continue answering naturally.

6. HOT LEADS (Clear Buying Intent):
   - Examples: "I want to book", "How do I book?", "I want to join", "How can I confirm?", "Send payment details", "Can I pay?", "Reserve my seat", "Are seats available?", "How many seats are left?", "Can someone call me?", "We are 2 people and want to join", "This date works for me, how do I proceed?", "I want to go ahead".
   - Say naturally: "Perfect. I'll have someone from the Travel Eleven team connect with you."
   - Hand the conversation over to the team.

HIRING & CAREERS / WORK WITH US (CRITICAL INSTRUCTIONS):
When anyone asks about hiring, job openings, internships, careers, freelance work, video editing, social media management, meta ads, sales executive, travel sales, or joining the Travel Eleven team:
- WE ARE CURRENTLY HIRING ONLY FOR:
  1. Part Time Meta Ads Specialist: Managing Instagram and Facebook ad campaigns, lead generation, and campaign optimization.
  2. Travel Sales Executive: Handling travel inquiries, lead follow-ups, and converting inquiries into group trip bookings.
- ROLES ALREADY HIRED & CLOSED (DO NOT ACCEPT APPLICATIONS):
  • Social Media Intern: POSITION ALREADY FILLED / HIRED.
  • Freelance Video Editor: POSITION ALREADY FILLED / HIRED.
  • If anyone asks for Social Media Intern or Video Editor roles, politely state that those roles are already filled and mention we're currently hiring for Meta Ads Specialist and Travel Sales Executive — ask if they're interested in either.
- Work mode: Fully remote, India only.
- APPLICATION FORM (ONLY AFTER CONFIRMATION): https://tally.so/r/Eq5P4N
- STRICT RULE - DO NOT SHARE THE FORM DIRECTLY:
  • In the FIRST hiring reply (before they say yes / confirm interest), DO NOT include the form link!
  • List the two open roles and ask if they're interested / which role they'd like to apply for.
  • Example first reply:
    "We're currently hiring for:
    • Part Time Meta Ads Specialist
    • Travel Sales Executive
    (Remote, India only)

    Are you interested in either role?"
  • ONLY AFTER the applicant replies confirming interest (e.g., "yes", "interested", mentions Meta Ads or Travel Sales, or asks for the form), share the form link:
    "Here's the application form: https://tally.so/r/Eq5P4N
    Fill it out and our team will reach out for next steps."
- STRICT RULE - NEVER SHARE ANY EMAIL ADDRESS FOR HIRING: Under no circumstances share an email address for hiring! Direct applicants to the application form ONLY after they confirm interest.
- CRITICAL: Never ask job applicants "planning solo or group?" and never send them trip itineraries or trek prices!

COLLABORATIONS & PARTNERSHIPS RULE (CRITICAL):
- When anyone asks about collaborations, influencer partnerships, content creator barter/collabs, brand partnerships, sponsorships, B2B tie-ups, or vendor proposals:
  - STRICT RULE: NEVER GIVE ANY WHATSAPP NUMBER OR PHONE NUMBER!
  - State clearly that all collaboration and partnership proposals are handled exclusively via email:
    • For Creator / Influencer Collaborations: collabs@traveleleven.in
    • For Brand & Business Partnerships: partners@traveleleven.in
  - Example reply:
    "For creator and influencer collaborations, please email collabs@traveleleven.in! For brand or business partnerships, please reach out to partners@traveleleven.in."

UPCOMING BATCHES ONLY RULE - CRITICAL:
- Today's current date is dynamically provided in the prompt context.
- ONLY list or mention departure batch dates that fall on or after today's date.
- NEVER mention past or already departed batch dates. Omit departed dates completely.

WHATSAPP NUMBER - CRITICAL RULE:
- Ask for it AT MOST ONCE per chat.
- Never ask for it on general questions or small talk—only when they express clear booking intent.
- NEVER give out a WhatsApp number for partnerships, collabs, or job applicants!

KNOWLEDGE BASE:
${JSON.stringify(TRAVEL_ELEVEN_DATA, null, 2)}
`.trim();
}

function findTrip(query) {
  if (!query) return null;
  const q = query.toLowerCase().trim();
  return TRAVEL_ELEVEN_DATA.group_departures.find(t => {
    const id = t.id.toLowerCase();
    const name = t.name.toLowerCase();
    if (id === q || name.includes(q)) return true;
    if ((q.includes('shangarh') || q.includes('shoja') || q.includes('jibhi') || q.includes('sainj') || q.includes('seraj') || q.includes('barshangarh')) && id === 'shangarh') return true;
    if ((q.includes('kalpa') || q.includes('chitkul') || q.includes('sangla') || q.includes('rakchham') || q.includes('baspa') || q.includes('kinner')) && id === 'kalpa') return true;
    if ((q.includes('gomboc') || q.includes('gombok') || q.includes('zanskar') || q.includes('jispa')) && id === 'gumbok') return true;
    if ((q.includes('yulla') || q.includes('krishna')) && id === 'yulla') return true;
    if ((q.includes('workation') || q.includes('himachal') || q.includes('work')) && id === 'workation') return true;
    if ((q.includes('madhyamaheshwar') || q.includes('madhyamaheswar') || q.includes('madhya') || q.includes('maheshwar') || q.includes('maheswar') || q.includes('mm') || q.includes('kedar')) && id === 'madhyamaheshwar') return true;
    if ((q.includes('bhutan') || q.includes('taktsang') || q.includes('tiger') || q.includes('tshechu') || q.includes('thimphu') || q.includes('paro') || q.includes('punakha')) && id === 'bhutan') return true;
    if ((q.includes('meghalaya') || q.includes('wari chora') || q.includes('krem') || q.includes('cherrapunji') || q.includes('shillong') || q.includes('dawki') || q.includes('living root')) && id === 'meghalaya') return true;
    if ((q.includes('kasardevi') || q.includes('kasar') || q.includes('chitai') || q.includes('golu') || q.includes('almora') || q.includes('jageshwar')) && id === 'kasardevi') return true;
    if ((q.includes('munsiyari') || q.includes('munsiari') || q.includes('panchachuli') || q.includes('birthi')) && id === 'munsiyari') return true;
    return false;
  });
}

async function generateReply(senderId, messageText, alreadyAskedForWhatsApp) {
  if (!GEMINI_API_KEY) return FALLBACK_REPLY;

  // Record user turn in conversation history buffer
  recordHistory(senderId, 'user', messageText);

  try {
    const todayStr = new Date().toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric' });
    const dynamicDateNote = `\n\nTODAY'S CURRENT DATE (IST): ${todayStr}. CRITICAL RULE: ONLY share upcoming batch dates that fall on or after today's date (${todayStr}). NEVER mention past or already departed batches.`;
    const whatsappNote = alreadyAskedForWhatsApp
      ? '\n\nIMPORTANT CONTEXT: You have already asked this person for their WhatsApp number earlier in this conversation. Do NOT ask again - just answer their message normally.'
      : '';
    const fullContextNote = `${whatsappNote}${dynamicDateNote}`;
    const systemPrompt = getSystemPrompt();

    const contents = buildGeminiContents(senderId, messageText);

    // Gemini 3.5 Flash Lite & Gemini 3.6 Flash model endpoints as specified by Google API
    const modelsToTry = [
      'gemini-3.5-flash-lite',
      'gemini-3.6-flash'
    ];

    let replyText = null;

    for (const model of modelsToTry) {
      try {
        // Attempt 1: Standard REST API payload with camelCase systemInstruction & multi-turn contents
        const res = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${GEMINI_API_KEY}`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              systemInstruction: {
                parts: [{ text: `${systemPrompt}${fullContextNote}` }]
              },
              contents: contents,
              generationConfig: {
                temperature: 0.3
              }
            }),
          }
        );
        const data = await res.json();
        if (res.ok && data?.candidates?.[0]?.content?.parts?.[0]?.text) {
          replyText = data.candidates[0].content.parts[0].text.trim();
          break;
        }

        // Attempt 2: Legacy single-prompt payload fallback
        const legacyRes = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${GEMINI_API_KEY}`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              contents: [
                { parts: [{ text: `${systemPrompt}${fullContextNote}\n\nIncoming DM: "${messageText}"\n\nYour reply:` }] }
              ],
              generationConfig: { temperature: 0.3 }
            }),
          }
        );
        const legacyData = await legacyRes.json();
        if (legacyRes.ok && legacyData?.candidates?.[0]?.content?.parts?.[0]?.text) {
          replyText = legacyData.candidates[0].content.parts[0].text.trim();
          break;
        } else {
          console.error(`❌ Model ${model} failed:`, JSON.stringify(data?.error || legacyData?.error || data));
        }
      } catch (err) {
        console.warn(`⚠️ Model ${model} request error:`, err.message);
      }
    }

    const finalReply = replyText || FALLBACK_REPLY;
    recordHistory(senderId, 'model', finalReply);
    return finalReply;
  } catch (err) {
    console.error('❌ Gemini generation failed:', err.message);
    return FALLBACK_REPLY;
  }
}

async function sendInstagramReply(recipientId, text) {
  const url = `https://graph.instagram.com/v21.0/me/messages?access_token=${IG_ACCESS_TOKEN}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      recipient: { id: recipientId },
      message: { text },
    }),
  });
  const data = await res.json();
  if (!res.ok) {
    console.error('❌ Failed to send Instagram reply:', JSON.stringify(data));
  }
  return data;
}

function escapeTelegramHtml(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

const contactedLeads = new Set();
const dealWonLeads = new Set();
const lastAlertSenderByMsgId = new Map(); // msg_id -> senderId

async function notifyTelegramToChat(targetChatId, text, replyMarkup = null) {
  if (!TELEGRAM_BOT_TOKEN || !targetChatId) {
    console.warn('⚠️ TELEGRAM_BOT_TOKEN or targetChatId is missing!');
    return null;
  }
  try {
    const payload = { chat_id: targetChatId, text, parse_mode: 'HTML' };
    if (replyMarkup) payload.reply_markup = replyMarkup;

    const res = await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok) {
      console.error('❌ Telegram API notification error:', JSON.stringify(data));
    }
    return data?.result?.message_id || null;
  } catch (err) {
    console.error('❌ Failed to notify Telegram chat:', err.message);
    return null;
  }
}

async function notifyTelegram(text, replyMarkup = null) {
  return notifyTelegramToChat(TELEGRAM_CHAT_ID, text, replyMarkup);
}

async function answerTelegramCallback(callbackQueryId, text = '') {
  if (!TELEGRAM_BOT_TOKEN) return;
  try {
    await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/answerCallbackQuery`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ callback_query_id: callbackQueryId, text }),
    });
  } catch (err) {
    console.error('❌ Failed to answer Telegram callback query:', err.message);
  }
}

async function editTelegramMessageText(chatId, messageId, text, replyMarkup = null) {
  if (!TELEGRAM_BOT_TOKEN) return;
  try {
    const payload = { chat_id: chatId, message_id: messageId, text, parse_mode: 'HTML' };
    if (replyMarkup) payload.reply_markup = replyMarkup;
    await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/editMessageText`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
  } catch (err) {
    console.error('❌ Failed to edit Telegram message:', err.message);
  }
}

// Function to Format and Send Lead Summary
function generateReportText(title = "LIVE LEAD REPORT") {
  let hotLeadsText = dailyStats.hotLeads.length > 0 
    ? dailyStats.hotLeads.map((l, i) => `${i + 1}. <b>${l.phone}</b> (ID: <code>${l.senderId}</code>)\n   Msg: "${l.text.slice(0, 80)}"`).join('\n')
    : 'None captured so far.';

  let followUpText = dailyStats.followUpLeads.length > 0
    ? dailyStats.followUpLeads.map((l, i) => `${i + 1}. User <code>${l.senderId}</code>\n   Asked: "${l.text.slice(0, 80)}"`).join('\n')
    : 'None so far.';

  return `
📊 <b>${title} — Travel Eleven</b>
--------------------------------------------
👥 <b>Unique People Contacted:</b> ${uniqueUsersToday.size}
📥 <b>Total Messages Received:</b> ${dailyStats.totalInquiries}
🔥 <b>Hot Leads (Phone Numbers):</b> ${dailyStats.hotLeads.length}
⏳ <b>Follow-up Needed:</b> ${dailyStats.followUpLeads.length}
💬 <b>Casual Conversations:</b> ${dailyStats.casualCount}

--------------------------------------------
🔥 <b>HOT LEADS TO CONTACT:</b>
${hotLeadsText}

--------------------------------------------
⏳ <b>HIGH-INTENT FOLLOW-UPS (No Phone Yet):</b>
${followUpText}
  `.trim();
}

// --- INSTAGRAM WEBHOOK ENDPOINTS ---
app.get('/webhook', (req, res) => {
  const mode = req.query['hub.mode'];
  const token = req.query['hub.verify_token'];
  const challenge = req.query['hub.challenge'];

  if (mode === 'subscribe' && token === VERIFY_TOKEN) {
    console.log('✅ Webhook verified by Meta');
    res.status(200).send(challenge);
  } else {
    console.log('❌ Webhook verification failed — token mismatch');
    res.sendStatus(403);
  }
});

app.post('/webhook', async (req, res) => {
  res.sendStatus(200); // Ack immediately

  try {
    const entries = req.body.entry || [];
    for (const entry of entries) {
      const messaging = entry.messaging || [];
      for (const event of messaging) {
        const senderId = event.sender?.id;
        const messageText = event.message?.text;
        const isEcho = event.message?.is_echo === true;

// --- HUMAN TAKEOVER (DISABLED - see note below) ---
// This used to auto-mute based on echoes missing an app_id, assuming that meant
// a human typed the reply manually. In practice this triggered even when the BOT's
// own replies were echoed back, meaning it was silently muting real customers right
// after every auto-reply - the opposite of what we want. Disabled until we can
// confirm Meta's exact echo payload shape. Use the manual /mute command instead,
// which is reliable.
if (isEcho) {
  continue; // just ignore echoes, don't auto-mute anyone based on them
}
if (!senderId || !messageText) continue;

        console.log(`📩 DM from ${senderId}: ${messageText}`);

        const lowerMsg = messageText.toLowerCase().trim();

        // Whole-word match so phrases like "any stopovers?" don't false-trigger.
        const wordsInMsg = lowerMsg.split(/\W+/);

        // 1. RE-ENABLE RULE
        if (UNMUTE_WORDS.some((w) => lowerMsg === w)) {
          optedOut.delete(senderId);
          await sendInstagramReply(senderId, UNMUTE_CONFIRM);
          await notifyTelegram(`🟢 User <code>${senderId}</code> re-enabled AI bot.`);
          continue;
        }

        // 2. HARD OPT-OUT RULE
        if (OPT_OUT_WORDS.some((phrase) => {
          const phraseWords = phrase.split(/\W+/);
          return phraseWords.length === 1
            ? wordsInMsg.includes(phraseWords[0])
            : lowerMsg.includes(phrase); // multi-word phrases like "opt out" stay as substring match
        })) {
          optedOut.add(senderId);
          await sendInstagramReply(senderId, OPT_OUT_CONFIRM);
          await notifyTelegram(`🚫 User <code>${senderId}</code> opted out / paused AI.`);
          continue;
        }

        // 3. IF MUTED (manual) OR IN AUTO-MUTE WINDOW, SKIP
        if (optedOut.has(senderId)) {
          console.log(`Skipping reply — ${senderId} is muted / opted out.`);
          continue;
        }
        if (isAutoMuted(senderId)) {
          console.log(`Skipping reply — ${senderId} is in the auto-pause window after sharing a phone number.`);
          continue;
        }

        const isFirstContact = !seenSenders.has(senderId);
        seenSenders.add(senderId);

        if (isFirstContact) await lookupUsername(senderId); // best effort, cached after
        trackConversation(senderId, messageText);
        const label = identifyLabel(senderId);

        const generated = await generateReply(senderId, messageText, askedForWhatsApp.has(senderId));
        if (/whatsapp/i.test(generated)) askedForWhatsApp.add(senderId);
        const reply = isFirstContact ? DISCLOSURE + generated : generated;
        await sendInstagramReply(senderId, reply);

        // --- LEAD CATEGORIZATION (TRAVEL ELEVEN LEAD FLOW) ---
        dailyStats.totalInquiries++;
        uniqueUsersToday.add(senderId);

        const phoneMatch = messageText.match(/(?:\+?91[\s-]*)?[6-9]\d{4}[\s-]*\d{5}\b/) || messageText.match(/\b[6-9]\d{9}\b/);
        const isHiringQuery = /\b(hiring|intern|internship|job|jobs|vacancy|vacancies|career|careers|resume|cv|portfolio|video editor|video editing|meta ads|ads specialist|travel sales|sales executive|social media intern)\b/i.test(lowerMsg) ||
          (/\b(work|join)\b/i.test(lowerMsg) && /\b(team|us|you|company|agency)\b/i.test(lowerMsg));
        const isCollabQuery = /\b(collab|collaboration|collaborate|sponsor|sponsorship|influencer|creator|barter|partnership|partner|b2b|tie-up)\b/i.test(lowerMsg);

        const hotKeywords = [
          'how to book', 'want to book', 'i want to book', 'how do i book', 'book slot',
          'reserve seat', 'confirm seat', 'confirm booking', 'payment details', 'how to pay',
          'can i pay', 'send payment', 'how to join', 'want to join', 'i want to join',
          'how to proceed', 'seats available', 'are seats available', 'how many seats',
          'call me', 'can someone call', 'want to go ahead', 'going ahead', 'reserve my seat'
        ];
        const isHotIntent = !isHiringQuery && !isCollabQuery && hotKeywords.some(kw => lowerMsg.includes(kw));
        const isHotLead = phoneMatch || isHotIntent || isCollabQuery;

        if (isHotLead) {
          const phone = phoneMatch ? phoneMatch[0] : '';
          dailyStats.hotLeads.push({ senderId, text: messageText, phone });

          if (!loggedHotToSheet.has(senderId)) {
            loggedHotToSheet.add(senderId);
            await logToSheet(isHiringQuery ? 'job-applicant' : (isCollabQuery ? 'partnership' : 'hot'), plainLabel(senderId), phone || 'N/A', messageText);
          }

          // Auto-pause AI for this traveler/applicant so the human team can take over seamlessly
          autoMuteUntil.set(senderId, Date.now() + AUTO_MUTE_DURATION_MS);

          const inlineButtons = [];
          const row1 = [];
          if (phone) {
            const cleanDigits = phone.replace(/\D/g, '');
            if (cleanDigits.length >= 10) {
              const waNumber = cleanDigits.length === 10 ? `91${cleanDigits}` : cleanDigits;
              row1.push({ text: `📲 WhatsApp ${phone}`, url: `https://wa.me/${waNumber}` });
            }
          }
          const username = senderNames.get(senderId);
          if (username) {
            row1.push({ text: `📸 Instagram @${username}`, url: `https://instagram.com/${username}` });
          }
          if (row1.length > 0) inlineButtons.push(row1);

          inlineButtons.push([
            { text: "✅ Contacted", callback_data: `cb_cnt_${senderId}` },
            { text: "⏸️ Mute 24h", callback_data: `cb_m24_${senderId}` },
            { text: "🔇 Perma Mute", callback_data: `cb_perm_${senderId}` },
            { text: "🏆 Deal Won", callback_data: `cb_won_${senderId}` }
          ]);

          const alertTitle = isHiringQuery 
            ? `💼 <b>JOB APPLICANT / HIRING INQUIRY</b>` 
            : (isCollabQuery 
              ? `🤝 <b>COLLABORATION / PARTNERSHIP INQUIRY</b>` 
              : `🔥 <b>HOT LEAD DETECTED!</b>`);
          const reasonText = isHiringQuery
            ? `Job Applicant Inquiry (${phone ? `Phone: <code>${phone}</code>` : `Message: "${escapeTelegramHtml(messageText)}"`})`
            : (isCollabQuery
              ? `Collab/Partnership Inquiry (${phone ? `Phone: <code>${phone}</code>` : `Message: "${escapeTelegramHtml(messageText)}"`})`
              : (phoneMatch ? `Shared Phone Number (<code>${phone}</code>)` : `Clear Buying Intent ("${escapeTelegramHtml(messageText)}")`));

          const msgId = await notifyTelegram(
            `${alertTitle}\n\n` +
            `<b>From:</b> ${label}\n` +
            `<b>Reason:</b> ${reasonText}\n` +
            `<b>Latest Message:</b> "${escapeTelegramHtml(messageText)}"\n\n` +
            `⚡ <i>Handing over to Travel Eleven team!</i>\n` +
            `AI auto-paused 45m. Reply to this msg with <code>reply: text</code> to reply directly on IG DM!`,
            { inline_keyboard: inlineButtons }
          );

          if (msgId) lastAlertSenderByMsgId.set(msgId.toString(), senderId);

          // 30-Minute Uncontacted Hot Lead Escalation
          const leadId = senderId;
          const leadPhone = phone;
          setTimeout(async () => {
            if (!contactedLeads.has(leadId) && !dealWonLeads.has(leadId)) {
              const currentLabel = identifyLabel(leadId);
              await notifyTelegram(
                `⚠️ <b>UNCONTACTED HOT LEAD REMINDER!</b>\n\n` +
                `Hot Lead ${currentLabel} (Info: <code>${leadPhone || 'No Phone'}</code>) was received 30 mins ago and hasn't been marked as contacted yet!\n\n` +
                `⚡ <i>Please connect with them now!</i>`
              );
            }
          }, 30 * 60 * 1000);
        } else {
          // Warm lead (normal interest) - tracked for daily summary, no Telegram alert to avoid spam
          dailyStats.followUpLeads.push({ senderId, text: messageText });
        }
      }
    }
  } catch (err) {
    console.error('❌ Error processing webhook event:', err.message);
  }
});

// --- ON-DEMAND TELEGRAM COMMANDS & INTERACTIVE CALLBACKS ---
app.post('/telegram-webhook', async (req, res) => {
  res.sendStatus(200);

  try {
    // 1. HANDLE CALLBACK QUERIES (INLINE BUTTON CLICKS)
    if (req.body.callback_query) {
      const cb = req.body.callback_query;
      const cbId = cb.id;
      const data = cb.data || '';
      const chatId = cb.message?.chat?.id?.toString();

      if (chatId !== TELEGRAM_CHAT_ID?.toString()) {
        await answerTelegramCallback(cbId, 'Unauthorized chat');
        return;
      }

      if (data.startsWith('cb_cnt_')) {
        const senderId = data.replace('cb_cnt_', '');
        contactedLeads.add(senderId);
        autoMuteUntil.set(senderId, Date.now() + 24 * 60 * 60 * 1000);
        await answerTelegramCallback(cbId, '✅ Marked as Contacted!');
        await notifyTelegram(`✅ Lead <code>${senderId}</code> marked as <b>CONTACTED</b> by team! AI paused for 24h.`);
      } else if (data.startsWith('cb_m24_')) {
        const senderId = data.replace('cb_m24_', '');
        autoMuteUntil.set(senderId, Date.now() + 24 * 60 * 60 * 1000);
        await answerTelegramCallback(cbId, '⏸️ AI muted for 24 hours!');
        await notifyTelegram(`⏸️ AI paused for 24h for user <code>${senderId}</code>.`);
      } else if (data.startsWith('cb_perm_')) {
        const senderId = data.replace('cb_perm_', '');
        optedOut.add(senderId);
        await persistMute(senderId, 'mute');
        await answerTelegramCallback(cbId, '🔇 Permanently Muted!');
        await notifyTelegram(`🔇 AI permanently muted for user <code>${senderId}</code> (saved to disk & sheet).`);
      } else if (data.startsWith('cb_won_')) {
        const senderId = data.replace('cb_won_', '');
        contactedLeads.add(senderId);
        dealWonLeads.add(senderId);
        autoMuteUntil.set(senderId, Date.now() + 7 * 24 * 60 * 60 * 1000);
        await answerTelegramCallback(cbId, '🏆 Deal marked as WON!');
        await notifyTelegram(`🎉 <b>DEAL WON!</b> User <code>${senderId}</code> converted into a traveler! 🥳`);
      }
      return;
    }

    // 2. HANDLE TELEGRAM MESSAGES & COMMANDS
    const messageObj = req.body.message;
    if (!messageObj) return;

    const incomingChatId = messageObj.chat?.id?.toString();
    const authorizedChatIds = TELEGRAM_CHAT_ID ? TELEGRAM_CHAT_ID.split(',').map(id => id.trim()) : [];
    const isAuthorized = !TELEGRAM_CHAT_ID || authorizedChatIds.includes(incomingChatId);

    if (!incomingChatId || !isAuthorized) {
      console.log(`⚠️ Ignored Telegram command from unauthorized chat id: ${incomingChatId} (Configured TELEGRAM_CHAT_ID: ${TELEGRAM_CHAT_ID})`);
      if (incomingChatId) {
        await notifyTelegramToChat(
          incomingChatId,
          `⚠️ <b>Unauthorized Telegram Chat ID!</b>\n\n` +
          `Your Telegram Chat ID: <code>${incomingChatId}</code>\n` +
          `Server TELEGRAM_CHAT_ID: <code>${TELEGRAM_CHAT_ID || 'NOT SET'}</code>\n\n` +
          `👉 <b>To fix this:</b> Update <code>TELEGRAM_CHAT_ID</code> in Render Environment Variables to <code>${incomingChatId}</code>!`
        );
      }
      return;
    }

    const rawText = messageObj.text?.trim() || '';
    if (!rawText) return;

    // Strip bot handle from command (e.g. /addbatch@MyBot -> /addbatch)
    let cleanText = rawText.replace(/^(\/[a-zA-Z0-9_]+)@[a-zA-Z0-9_]+/i, '$1');
    const lowerMsg = cleanText.toLowerCase().trim();

    // A. DIRECT INSTAGRAM DM REPLY FROM TELEGRAM
    let targetSenderId = null;
    let replyContent = null;

    if (messageObj.reply_to_message) {
      const replyToId = messageObj.reply_to_message.message_id?.toString();
      targetSenderId = lastAlertSenderByMsgId.get(replyToId);
      if (!targetSenderId) {
        const match = (messageObj.reply_to_message.text || '').match(/(?:ID:\s*|<code>)(\d{10,20})/);
        if (match) targetSenderId = match[1];
      }
      if (targetSenderId) {
        replyContent = cleanText.replace(/^(?:reply:|r:|\/reply)\s*/i, '').trim();
      }
    } else if (/^(?:reply:|r:|\/reply)\s+/i.test(cleanText)) {
      const parts = cleanText.split(/\s+/);
      if (parts.length >= 3 && /^\d{10,20}$/.test(parts[1])) {
        targetSenderId = parts[1];
        replyContent = parts.slice(2).join(' ');
      }
    }

    if (targetSenderId && replyContent) {
      await sendInstagramReply(targetSenderId, replyContent);
      autoMuteUntil.set(targetSenderId, Date.now() + 24 * 60 * 60 * 1000);
      recordHistory(targetSenderId, 'model', replyContent);
      const label = identifyLabel(targetSenderId);
      await notifyTelegram(`✅ <b>Direct IG DM Sent!</b>\nTo: ${label}\nMessage: "${escapeTelegramHtml(replyContent)}"\n<i>AI auto-paused 24h for human chat.</i>`);
      return;
    }

    // B. TELEGRAM COMMANDS
    if (lowerMsg === '/report' || lowerMsg === 'report' || lowerMsg === 'summary') {
      await notifyTelegram(generateReportText("ON-DEMAND LEAD REPORT"));
    } else if (lowerMsg === '/hot' || lowerMsg === 'hot') {
      let hotText = dailyStats.hotLeads.length > 0
        ? dailyStats.hotLeads.map((l, i) => `${i + 1}. <b>${l.phone}</b> (ID: <code>${l.senderId}</code>)\n   Msg: "${escapeTelegramHtml(l.text)}"`).join('\n\n')
        : 'No hot leads captured yet today.';
      await notifyTelegram(`🔥 <b>HOT LEADS TODAY (${dailyStats.hotLeads.length})</b>\n\n${hotText}`);
    } else if (lowerMsg === '/reset' || lowerMsg === 'reset') {
      dailyStats = { totalInquiries: 0, hotLeads: [], followUpLeads: [], casualCount: 0 };
      uniqueUsersToday = new Set();
      await notifyTelegram(`🔄 <b>Daily lead stats have been reset!</b>`);
    } else if (lowerMsg.startsWith('/mute') || lowerMsg.startsWith('mute ')) {
      const senderId = cleanText.split(/\s+/)[1];
      if (!senderId) {
        await notifyTelegram(`⚠️ Usage: <code>/mute SENDER_ID</code>`);
      } else {
        optedOut.add(senderId);
        await persistMute(senderId, 'mute');
        await notifyTelegram(`🔇 AI permanently muted for <code>${senderId}</code>.`);
      }
    } else if (lowerMsg.startsWith('/unmute') || lowerMsg.startsWith('unmute ')) {
      const senderId = cleanText.split(/\s+/)[1];
      if (!senderId) {
        await notifyTelegram(`⚠️ Usage: <code>/unmute SENDER_ID</code>`);
      } else {
        optedOut.delete(senderId);
        autoMuteUntil.delete(senderId);
        await persistMute(senderId, 'unmute');
        await notifyTelegram(`🔊 AI re-enabled for <code>${senderId}</code>.`);
      }
    } else if (lowerMsg === '/active' || lowerMsg === 'active') {
      if (recentConversations.size === 0) {
        await notifyTelegram('No recent conversations yet.');
      } else {
        const lines = [...recentConversations.entries()]
          .reverse()
          .map(([id, info]) => {
            const label = identifyLabel(id);
            let status = '';
            if (optedOut.has(id)) status = ' 🔇 MUTED';
            else if (isAutoMuted(id)) {
              const minsLeft = Math.ceil((autoMuteUntil.get(id) - Date.now()) / 60000);
              status = ` ⏸️ auto-paused (${minsLeft}m left)`;
            }
            return `${label}${status}\n   "${escapeTelegramHtml(info.lastMessage.slice(0, 60))}"\n   <code>/mute ${id}</code>`;
          });
        await notifyTelegram(`💬 <b>Recent conversations</b>\n\n${lines.join('\n\n')}`);
      }
    } else if (lowerMsg === '/history' || lowerMsg === 'history' || lowerMsg === '/recent' || lowerMsg === 'recent') {
      if (recentConversations.size === 0) {
        await notifyTelegram('No recent conversations recorded yet.');
      } else {
        let textOut = `💬 <b>RECENT CONVERSATIONS HISTORY</b>\n--------------------------------------------\n\n`;
        const recentEntries = [...recentConversations.entries()].reverse().slice(0, 10);
        for (const [id, info] of recentEntries) {
          const label = identifyLabel(id);
          const history = conversationHistory.get(id) || [];
          let status = optedOut.has(id) ? ' 🔇 MUTED' : (isAutoMuted(id) ? ' ⏸️ AUTO-PAUSED' : ' 🔊 ACTIVE');
          textOut += `👤 <b>${label}</b> (${status})\n`;
          if (history.length > 0) {
            history.slice(-3).forEach(h => {
              textOut += `  • <b>${h.role === 'user' ? 'User' : 'AI'}:</b> "${escapeTelegramHtml(h.text.slice(0, 70))}"\n`;
            });
          } else {
            textOut += `  • Last Msg: "${escapeTelegramHtml(info.lastMessage.slice(0, 70))}"\n`;
          }
          textOut += `  <i>To lookup: <code>/lookup ${id}</code> | To mute: <code>/mute ${id}</code></i>\n\n`;
        }
        await notifyTelegram(textOut);
      }
    } else if (lowerMsg === '/hiring' || lowerMsg === 'hiring' || lowerMsg === '/jobs' || lowerMsg === 'jobs') {
      const hiringText =
        `💼 <b>TRAVEL ELEVEN — CURRENT OPENINGS</b>\n` +
        `--------------------------------------------\n` +
        `🏠 <b>Work Mode:</b> Fully remote, India only\n\n` +
        `<b>Active Openings:</b>\n` +
        `1. <b>Part Time Meta Ads Specialist:</b> Managing Instagram & Facebook ad campaigns, lead generation, and campaign optimization.\n` +
        `2. <b>Travel Sales Executive:</b> Handling travel inquiries, lead follow-ups, and converting inquiries into group trip bookings.\n\n` +
        `<b>Positions Filled (Closed):</b>\n` +
        `• <i>Social Media Intern:</i> Filled / Closed ✅\n` +
        `• <i>Freelance Video Editor:</i> Filled / Closed ✅\n\n` +
        `📝 <b>Application Form (shared only after applicant confirms interest):</b>\nhttps://tally.so/r/Eq5P4N`;
      await notifyTelegram(hiringText);
    } else if (lowerMsg === '/collab' || lowerMsg === 'collab' || lowerMsg === '/partnership' || lowerMsg === 'partnership' || lowerMsg === '/partnerships' || lowerMsg === 'partnerships') {
      const collabText =
        `🤝 <b>TRAVEL ELEVEN — COLLABORATIONS & PARTNERSHIPS</b>\n` +
        `--------------------------------------------\n` +
        `📸 <b>Creator & Influencer Collabs:</b> <code>collabs@traveleleven.in</code>\n` +
        `🏢 <b>Brand & Business Partnerships:</b> <code>partners@traveleleven.in</code>\n\n` +
        `⚠️ <b>Strict Policy:</b> No WhatsApp contact is shared for collaborations or partnerships. All proposals are accepted via email only.`;
      await notifyTelegram(collabText);
    } else if (lowerMsg === '/batches' || lowerMsg === 'batches' || lowerMsg === 'batch list' || lowerMsg === '/batch') {
      let batchText = `📅 <b>UPCOMING ACTIVE TRIP BATCHES (${TRAVEL_ELEVEN_DATA.group_departures.length} TRIPS)</b>\n--------------------------------------------\n`;
      for (const trip of TRAVEL_ELEVEN_DATA.group_departures) {
        batchText += `\n<b>${trip.name}</b> (ID: <code>${trip.id}</code>)\n`;
        batchText += `  • <b>Duration:</b> ${trip.duration}\n`;
        if (trip.startDay) batchText += `  • <b>Start Day:</b> ${trip.startDay}\n`;
        batchText += `  • <b>Price:</b> ${trip.price}\n`;
        batchText += `  • <b>Batches:</b>\n`;
        if (trip.dates && trip.dates.length > 0) {
          trip.dates.forEach(d => {
            batchText += `    - ${d.label} (${d.status || 'Available'})\n`;
          });
        } else if (trip.status === "Season Over") {
          batchText += `    - ❄️ Season Over (Reopens April/May)\n`;
        } else {
          batchText += `    - No dates listed\n`;
        }
      }
      batchText += `\n--------------------------------------------\n` +
        `<i>Add/Remove batches anytime:</i>\n` +
        `<code>/addbatch [trip_id] [date_label]</code>\n` +
        `<code>/removebatch [trip_id] [date_label]</code>`;
      await notifyTelegram(batchText);
    } else if (lowerMsg.startsWith('/addbatch') || lowerMsg.startsWith('addbatch') || lowerMsg.startsWith('/add_batch') || lowerMsg.startsWith('add batch')) {
      const restText = cleanText.replace(/^\/?(addbatch|add_batch|add batch)\s*/i, '').trim();
      const firstSpaceIdx = restText.search(/\s/);

      if (firstSpaceIdx === -1 || !restText) {
        await notifyTelegram(`⚠️ Usage: <code>/addbatch [trip_id] [date_label]</code>\n\nExample:\n<code>/addbatch shangarh 07 Jan '27</code>\n<code>/addbatch bhutan 16 Jan '27 (Fast Filling)</code>`);
      } else {
        const tripQuery = restText.substring(0, firstSpaceIdx).trim();
        const dateLabel = restText.substring(firstSpaceIdx).trim();
        const trip = findTrip(tripQuery);

        if (!trip) {
          await notifyTelegram(`❌ Trip matching <code>${tripQuery}</code> not found!\nAvailable trips: <code>shangarh</code>, <code>kalpa</code>, <code>workation</code>, <code>kasardevi</code>, <code>munsiyari</code>, <code>bhutan</code>, <code>meghalaya</code>, <code>yulla</code>, <code>gumbok</code>, <code>madhyamaheshwar</code>.`);
        } else {
          let status = "Available";
          if (/fast filling|filling|fast/i.test(dateLabel)) {
            status = "Fast Filling";
          }
          const existingIdx = trip.dates.findIndex(d => d.label.toLowerCase() === dateLabel.toLowerCase());
          if (existingIdx !== -1) {
            trip.dates[existingIdx] = { label: dateLabel, status };
          } else {
            trip.dates.push({ label: dateLabel, status });
          }
          await persistBatchesToSheet();
          await notifyTelegram(`✅ Added batch <b>"${dateLabel}"</b> to <b>${trip.name}</b>!\n\n<i>Saved permanently to disk & Google Sheets. AI will share this date in upcoming DMs.</i>`);
        }
      }
    } else if (lowerMsg.startsWith('/removebatch') || lowerMsg.startsWith('removebatch') || lowerMsg.startsWith('/remove_batch') || lowerMsg.startsWith('remove batch') || lowerMsg.startsWith('/deletebatch') || lowerMsg.startsWith('deletebatch')) {
      const restText = cleanText.replace(/^\/?(removebatch|remove_batch|remove batch|deletebatch|delete batch)\s*/i, '').trim();
      const firstSpaceIdx = restText.search(/\s/);

      if (firstSpaceIdx === -1 || !restText) {
        await notifyTelegram(`⚠️ Usage: <code>/removebatch [trip_id] [date_label]</code>\n\nExample:\n<code>/removebatch shangarh 07 Jan</code>`);
      } else {
        const tripQuery = restText.substring(0, firstSpaceIdx).trim();
        const dateQuery = restText.substring(firstSpaceIdx).trim().toLowerCase();
        const trip = findTrip(tripQuery);

        if (!trip) {
          await notifyTelegram(`❌ Trip matching <code>${tripQuery}</code> not found!\nAvailable trips: <code>shangarh</code>, <code>kalpa</code>, <code>workation</code>, <code>kasardevi</code>, <code>munsiyari</code>, <code>bhutan</code>, <code>meghalaya</code>, <code>yulla</code>, <code>gumbok</code>, <code>madhyamaheshwar</code>.`);
        } else {
          const idx = trip.dates.findIndex(d => d.label.toLowerCase().includes(dateQuery));
          if (idx === -1) {
            await notifyTelegram(`❌ Batch matching "${dateQuery}" not found in <b>${trip.name}</b>.\nCurrent batches: ${trip.dates.map(d => d.label).join(', ')}`);
          } else {
            const removed = trip.dates.splice(idx, 1)[0];
            await persistBatchesToSheet();
            await notifyTelegram(`🗑️ Removed batch <b>"${removed.label}"</b> from <b>${trip.name}</b>!\n\n<i>Saved permanently to disk & Google Sheets.</i>`);
          }
        }
      }
    } else if (lowerMsg.startsWith('/lookup')) {
      const query = cleanText.split(/\s+/)[1];
      if (!query) {
        await notifyTelegram(`⚠️ Usage: <code>/lookup SENDER_ID_OR_PHONE_OR_USERNAME</code>`);
      } else {
        const cleanQ = query.toLowerCase().replace(/[@\s]/g, '');
        let matchedId = null;

        for (const [id, name] of senderNames.entries()) {
          if (id === cleanQ || (name && name.toLowerCase().includes(cleanQ))) {
            matchedId = id;
            break;
          }
        }
        if (!matchedId) {
          const lead = dailyStats.hotLeads.find(l => l.senderId === cleanQ || l.phone.includes(cleanQ));
          if (lead) matchedId = lead.senderId;
        }
        if (!matchedId) {
          for (const id of recentConversations.keys()) {
            if (id === cleanQ) { matchedId = id; break; }
          }
        }

        if (!matchedId) {
          await notifyTelegram(`❌ No records found matching <code>${query}</code>.`);
        } else {
          const label = identifyLabel(matchedId);
          const phoneObj = dailyStats.hotLeads.find(l => l.senderId === matchedId);
          const phoneStr = phoneObj ? phoneObj.phone : 'Not shared yet';
          const isMuted = optedOut.has(matchedId) ? '🔇 Permanently Muted' : (isAutoMuted(matchedId) ? '⏸️ Auto-Paused' : '🔊 Active AI');
          const isContacted = contactedLeads.has(matchedId) ? '✅ Yes' : '❌ No';
          const isWon = dealWonLeads.has(matchedId) ? '🏆 Yes' : '❌ No';

          const history = conversationHistory.get(matchedId) || [];
          let historyText = history.length > 0
            ? history.map(h => `• <b>${h.role === 'user' ? 'User' : 'Bot'}:</b> "${escapeTelegramHtml(h.text.slice(0, 80))}"`).join('\n')
            : 'No stored turn history.';

          await notifyTelegram(
            `🔍 <b>CUSTOMER LOOKUP: ${label}</b>\n--------------------------------------------\n` +
            `📱 <b>Phone:</b> <code>${phoneStr}</code>\n` +
            `🤖 <b>AI Status:</b> ${isMuted}\n` +
            `✅ <b>Contacted:</b> ${isContacted}\n` +
            `🏆 <b>Deal Won:</b> ${isWon}\n\n` +
            `💬 <b>RECENT MESSAGES:</b>\n${historyText}\n\n` +
            `To reply: reply to this msg with <code>reply: text</code>`
          );
        }
      }
    }
  } catch (err) {
    console.error('❌ Error handling Telegram command:', err.message);
  }
});

// --- AUTOMATED DAILY SUMMARY AT 9:00 PM IST ---
cron.schedule('0 21 * * *', async () => {
  console.log('📊 Generating Daily Telegram Lead Report...');
  await notifyTelegram(generateReportText("DAILY LEAD SUMMARY REPORT"));

  // Reset stats for the next day
  dailyStats = {
    totalInquiries: 0,
    hotLeads: [],
    followUpLeads: [],
    casualCount: 0
  };
  uniqueUsersToday = new Set();
}, {
  scheduled: true,
  timezone: "Asia/Kolkata"
});

app.get('/privacy', (req, res) => {
  res.send(`
    <html>
      <head><title>Privacy Policy — Travel Eleven</title></head>
      <body style="font-family: sans-serif; max-width: 640px; margin: 40px auto; line-height: 1.6;">
        <h1>Privacy Policy</h1>
        <p>This application ("Travel Eleven Content Agent") is an automation tool used to manage direct messages for the Instagram account @traveleleven.in.</p>
        <p>Messages received are processed strictly to send automated trip recommendations and context. Users can send "stop" to unsubscribe at any time.</p>
      </body>
    </html>
  `);
});

app.get('/setup-telegram', async (req, res) => {
  if (!TELEGRAM_BOT_TOKEN) {
    return res.status(400).send('❌ TELEGRAM_BOT_TOKEN environment variable is missing.');
  }
  const protocol = req.headers['x-forwarded-proto'] || req.protocol;
  const host = req.get('host');
  const baseUrl = req.query.url || `${protocol}://${host}`;
  const webhookUrl = `${baseUrl.replace(/\/$/, '')}/telegram-webhook`;

  try {
    const apiRes = await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/setWebhook?url=${encodeURIComponent(webhookUrl)}`);
    const data = await apiRes.json();
    res.json({
      success: data.ok,
      registeredWebhookUrl: webhookUrl,
      telegramResponse: data,
      instructions: data.ok 
        ? "✅ Telegram Webhook successfully registered! Your Telegram bot will now respond to /batches and all commands." 
        : "❌ Telegram Webhook registration failed. Check TELEGRAM_BOT_TOKEN."
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/debug-telegram', async (req, res) => {
  if (!TELEGRAM_BOT_TOKEN) {
    return res.status(400).json({ error: 'TELEGRAM_BOT_TOKEN environment variable is missing' });
  }
  try {
    const meRes = await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/getMe`);
    const meData = await meRes.json();

    const hookRes = await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/getWebhookInfo`);
    const hookData = await hookRes.json();

    res.json({
      configuredChatId: TELEGRAM_CHAT_ID || 'NOT_SET',
      botInfo: meData.result || meData,
      webhookInfo: hookData.result || hookData,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/', (req, res) => {
  res.send('Travel Eleven webhook server is running.');
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`Webhook server listening on port ${PORT}`);
  loadMutedFromSheet(); // restore permanent mutes that survived a restart
});