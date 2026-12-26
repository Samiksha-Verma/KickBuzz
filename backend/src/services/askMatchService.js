const Match = require('../models/Match');
const Ball = require('../models/Ball');
const Commentary = require('../models/Commentary');
const AssistantMessage = require('../models/AssistantMessage');
const HttpError = require('../utils/httpError');
const gemini = require('./geminiService');
const { localCheck } = require('./moderationService');
const { formatOvers, calculateRunRate, getCurrentOverIndex } = require('../utils/cricket');

const UNAVAILABLE_EN = 'This information is not currently available in the stored match data.';
const UNAVAILABLE_HI = 'यह जानकारी अभी संग्रहीत मैच डेटा में उपलब्ध नहीं है।';
const UNAVAILABLE_HINGLISH = 'Ye jankari abhi stored match data mein available nahi hai.';

function getUnavailableMsg(lang) {
  if (lang === 'hindi') return UNAVAILABLE_HI;
  if (lang === 'hinglish') return UNAVAILABLE_HINGLISH;
  return UNAVAILABLE_EN;
}

/**
 * Detect user language: 'hindi' (Devanagari), 'hinglish' (Roman Hindi), or 'english'.
 */
function detectLanguage(text) {
  const s = String(text || '');
  if (/[\u0900-\u097F]/.test(s)) return 'hindi';
  const hinglishPattern =
    /\b(hai|hain|haia|tha|thi|ka|ki|ke|kya|kitna|kitne|kitni|batao|btao|bata|batana|dikhao|kaun|kaunse|kon|koun|konsa|konse|kis|kisko|ne|sabse|zyada|jyada|mein|dono|abhi|aur|gire|gira|bane|bana|jeeta|jeet|jeeti|haar|haara|kaisa|kaisi|kaise|wala|wali|wale|nahi|nhi|mera|meri|mere|karo|kripya|acha|accha|bahut|shukriya|dhanyavad|namaste|khel|aaj|kab|hoga|honge|hogi|chal|rahe|raha|dusre|dusra|doosre|doosra|baki|baaki|agla|agle|aane|shuru|khatam|run\s+bane|over\s+mein)\b/i;
  if (hinglishPattern.test(s)) return 'hinglish';
  return 'english';
}

/**
 * Classify normal greetings / casual conversational messages (no DB match query needed).
 */
function detectGreetingType(text) {
  const q = String(text || '').toLowerCase().trim().replace(/[!.,?]+$/g, '');
  if (!q) return null;

  // Exclude anything that actually asks a cricket/match/stat question
  if (/\b(score|wicket|over|ball|run|match|team|player|batter|bowler|highest|won|win|result|jeeta|status|rate|crr|rrr|extra|six|four)\b/i.test(q)) {
    return null;
  }

  if (/^(hi+|hey+|hello+|namaste|namaskar|hola|yo|hlo|helo|sup|good\s+(morning|afternoon|evening|night)|gm|ge|gn)(\s+(there|krikbuzz|ai|bot|bro|friend))?$/i.test(q)) {
    return 'hello';
  }
  if (/(how\s+are\s+you|how\s+r\s+u|kaise\s+ho|kya\s+haal|kaisi\s+ho|आप\s+कैसे\s+हैं|कैसे\s+हो)/i.test(q)) {
    return 'how_are_you';
  }
  if (/(thank\s*you|thanks|thx|ty|shukriya|dhanyavad|धन्यवाद|शुक्रिया)/i.test(q)) {
    return 'thanks';
  }
  if (/(who\s+are\s+you|what\s+are\s+you|what\s+is\s+your\s+name|your\s+name|tum\s+kaun\s+ho|aap\s+kaun\s+ho|kaun\s+ho|आप\s+कौन\s+हैं|तुम\s+कौन\s+हो)/i.test(q)) {
    return 'who_are_you';
  }
  if (/^(bye+|goodbye|see\s+you|alvida|ok|okay|nice|cool|great|awesome|got\s+it|thik\s+hai|theek\s+hai)$/i.test(q)) {
    return 'closing';
  }
  if (/(help|what\s+can\s+you\s+do|kya\s+kar\s+sakte\s+ho|madad)/i.test(q)) {
    return 'help';
  }
  return null;
}

function getDeterministicGreeting(type, lang) {
  const map = {
    hello: {
      english: 'Hello! Welcome to Krikbuzz Live. How can I help you with cricket today?',
      hinglish: 'Hello! Krikbuzz Live mein aapka swagat hai. Aaj cricket ke baare mein kya jaanna chahte hain?',
      hindi: 'नमस्ते! Krikbuzz Live में आपका स्वागत है। आज क्रिकेट के बारे में मैं आपकी क्या मदद कर सकता हूँ?',
    },
    how_are_you: {
      english: "I'm doing great and ready to discuss cricket! Ask me about any live or completed match.",
      hinglish: 'Main bilkul badhiya hoon aur cricket par baat karne ke liye ready hoon! Koi bhi live ya completed match pooch sakte hain.',
      hindi: 'मैं बिल्कुल ठीक हूँ और क्रिकेट पर चर्चा के लिए तैयार हूँ! आप किसी भी लाइव या पूरे हुए मैच के बारे में पूछ सकते हैं।',
    },
    thanks: {
      english: "You're welcome! Let me know if you want to check any other match stats.",
      hinglish: 'You are welcome! Koi aur match ya stats jaanna ho to zaroor poochhna.',
      hindi: 'आपका स्वागत है! किसी और मैच या आंकड़े के बारे में पूछना हो तो बताएं।',
    },
    who_are_you: {
      english: "I'm Krikbuzz AI, your real-time cricket assistant powered by verified match data from MongoDB.",
      hinglish: 'Main Krikbuzz AI hoon, aapka real-time cricket assistant jo verified MongoDB match data se jawab deta hai.',
      hindi: 'मैं Krikbuzz AI हूँ, आपका रियल-टाइम क्रिकेट सहायक जो सत्यापित MongoDB मैच डेटा के आधार पर उत्तर देता है।',
    },
    help: {
      english: 'You can ask me about live scores, run rates, wickets, last overs, previous balls, completed match results, top scorers, best bowlers, or compare multiple matches in English, Hindi, or Hinglish.',
      hinglish: 'Aap mujhse live score, run rate, wickets, last over, previous ball, completed match results, top scorers, best bowlers, aur multiple matches ke baare mein English, Hindi ya Hinglish mein pooch sakte hain.',
      hindi: 'आप मुझसे लाइव स्कोर, रन रेट, विकेट, पिछला ओवर, पिछली गेंद, पूरे हुए मैचों के नतीजे, टॉप स्कोरर और सर्वश्रेष्ठ गेंदबाज़ के बारे में हिंदी, अंग्रेज़ी या हिंग्लिश में पूछ सकते हैं।',
    },
    closing: {
      english: 'Glad to help! Come back anytime for live cricket updates.',
      hinglish: 'Badhiya! Live cricket updates ke liye kabhi bhi wapas pooch sakte hain.',
      hindi: 'मदद करके खुशी हुई! लाइव क्रिकेट अपडेट के लिए कभी भी पूछें।',
    },
  };
  const group = map[type] || map.hello;
  return group[lang] || group.english;
}

/**
 * Dynamically tokenize team/match names from MongoDB and resolve which match(es)
 * the user is referring to — zero hardcoded match IDs or team names.
 */
function normalizeText(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function teamMatchesQuery(teamObj, normalizedQuery) {
  if (!teamObj) return false;
  const fullName = normalizeText(teamObj.name);
  const shortName = normalizeText(teamObj.shortName);
  const tokens = normalizedQuery.split(' ').filter(Boolean);

  if (fullName && normalizedQuery.includes(fullName)) return true;
  if (fullName && fullName.length >= 4) {
    const parts = fullName.split(' ').filter((p) => p.length >= 3);
    if (parts.some((p) => tokens.includes(p))) return true;
  }
  // Match short code as a whole word (avoid matching common words like 'in' or 'as' or 'so')
  const ambiguousShorts = new Set(['in', 'is', 'as', 'to', 'on', 'or', 'at', 'of', 'me', 'no', 'go', 'so', 'hi']);
  if (shortName && shortName.length >= 2 && !ambiguousShorts.has(shortName) && tokens.includes(shortName)) {
    return true;
  }
  // Handle concatenated names like "newzealand" vs "new zealand"
  const compactQuery = normalizedQuery.replace(/\s+/g, '');
  const compactName = fullName.replace(/\s+/g, '');
  if (compactName.length >= 5 && compactQuery.includes(compactName)) return true;
  return false;
}

function resolveMatchesFromQuery(question, allMatches) {
  const q = normalizeText(question);
  const matched = [];

  for (const m of allMatches) {
    const hitA = teamMatchesQuery(m.teamA, q);
    const hitB = teamMatchesQuery(m.teamB, q);
    if (hitA && hitB) {
      matched.push({ match: m, score: 3, hitA, hitB });
    } else if (hitA || hitB) {
      matched.push({ match: m, score: 1, hitA, hitB });
    } else if (normalizeText(m._id) === q || (m._id.length >= 4 && q.includes(normalizeText(m._id)))) {
      matched.push({ match: m, score: 2, hitA: false, hitB: false });
    }
  }

  // Prefer exact 2-team hits, then matches with recorded ball data (lastSeq > 0), then newest updatedAt
  const sortFn = (a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    const aHasData = (a.match.lastSeq || 0) > 0 ? 1 : 0;
    const bHasData = (b.match.lastSeq || 0) > 0 ? 1 : 0;
    if (bHasData !== aHasData) return bHasData - aHasData;
    return new Date(b.match.updatedAt || 0) - new Date(a.match.updatedAt || 0);
  };

  const exactPairs = matched.filter((x) => x.score >= 2);
  if (exactPairs.length > 0) {
    return exactPairs.sort(sortFn);
  }

  return matched.sort(sortFn);
}

function asksAboutMultipleMatches(q) {
  return /\b(both|dono|all\s+live|all\s+matches|sabhi\s+live|sabhi\s+match(?:es)?|saare\s+match(?:es)?|sare\s+match(?:es)?|compare|(?:kaun|kon|koun)\s*[-–]?\s*(?:kaun|kon|koun)?\s*se\s+match(?:es)?|kaunse\s+match(?:es)?|konse\s+match(?:es)?|which\s+match(?:es)?|what\s+match(?:es)?|currently\s+live|live\s+match(?:es)?|match(?:es)?\s+live|kitne\s+match(?:es)?|kitne\s+live|list\s+(of\s+)?(all\s+|live\s+)?match(?:es)?|ongoing\s+match(?:es)?|running\s+match(?:es)?|abhi\s+live)\b|दोनों|सभी\s+लाइव|कौन\s*से\s*मैच/i.test(
    q
  );
}

function asksTodayMatches(q) {
  return /\b(aaj|today|today's|todays)\b/i.test(q) && /\b(match(?:es)?|game|schedule|playing|hai|hain|honge)\b/i.test(q);
}

function asksGeneralCricketKnowledge(q) {
  if (/\b(stored|live|upcoming|completed|current|abhi|score|vs|versus|highest|most\s+runs|top\s+scorer|best\s+bowler|previous|last\s+over|last\s+ball|match\s+result)\b/i.test(q)) {
    return false;
  }
  return /\b(what\s+is\s+(an?\s+)?(lbw|powerplay|drs|free\s+hit|yorker|bouncer|dls|duckworth|maiden|super\s+over|hat\s*trick|follow\s*on|no\s+ball|wide\s+ball|leg\s+bye|bye|strike\s+rate|economy\s+rate|crease|off\s*side|leg\s*side|silly\s+point|yorker|googly|doosra)|how\s+many\s+balls\s+in\s+an\s+over|how\s+many\s+overs\s+in\s+(t20|odi)|cricket\s+rules|rules\s+of\s+cricket|explain\s+(lbw|powerplay|drs|dls|super\s+over)|meaning\s+of\s+(lbw|drs|dls))\b/i.test(
    q
  );
}

function getGeneralCricketFallback(q, lang) {
  const s = q.toLowerCase();
  if (/\blbw\b/.test(s)) {
    return lang === 'hinglish'
      ? 'LBW (Leg Before Wicket) tab hota hai jab ball bina bat lage batter ke pad/body par lage aur umpire ke hisaab se stumps ko hit karti.'
      : 'LBW (Leg Before Wicket) occurs when the ball strikes the batter’s body (usually pad) without hitting the bat and would have gone on to hit the stumps.';
  }
  if (/powerplay/.test(s)) {
    return 'Powerplay overs limit how many fielders can stand outside the 30-yard circle (e.g., 2 in T20 first 6 overs), encouraging attacking batting.';
  }
  if (/how\s+many\s+balls\s+in\s+an\s+over/.test(s)) {
    return 'A standard cricket over consists of 6 legal deliveries (wides and no-balls do not count toward the 6 legal balls).';
  }
  if (/free\s+hit/.test(s)) {
    return 'A free hit follows a no-ball in limited-overs cricket: the batter cannot be dismissed off it except by a run out (or obstructing the field / hit twice).';
  }
  if (/\bdrs\b/.test(s)) {
    return 'DRS (Decision Review System) lets teams challenge an on-field umpire’s decision using ball-tracking, UltraEdge, and video replay.';
  }
  if (/\byorker\b/.test(s)) {
    return 'A yorker is a delivery pitched right at or near the batter’s feet/popping crease, making it hard to hit.';
  }
  if (/super\s+over/.test(s)) {
    return 'A Super Over is a one-over (6 legal balls, 2 wickets max) tie-breaker played when a limited-overs match finishes tied.';
  }
  return 'I can explain cricket rules (like LBW, Powerplay, Free Hit, DRS, Super Over) and check live, upcoming, and completed matches from MongoDB.';
}

function asksOtherMatch(q) {
  return /\b(dusre|dusra|doosre|doosra|other\s+(live\s+)?match|another\s+(live\s+)?match|other\s+live|second\s+live|baki\s+match|baaki\s+match|next\s+live\s+match|dusri\s+match|दूसरे\s+मैच|दूसरा\s+मैच)\b/i.test(
    q
  );
}

function asksUpcomingMatches(q) {
  return /\b(upcoming|scheduled|schedule|aane\s+wal[ae]|future\s+match|next\s+match|kab\s+(start|shuru)|start\s+time|starting\s+time|when\s+does.*start|when\s+is.*scheduled)\b|आगामी|कब\s+शुरू/i.test(
    q
  );
}

function asksCompletedMatches(q) {
  return /\b(completed\s+match|finished\s+match|previous\s+completed|last\s+completed|pichl[ae]\s+match|pichle\s+completed|khatam\s+hua|pura\s+hua)\b|पिछला\s+मैच|पिछले\s+मैच|पूरे\s+हुए/i.test(
    q
  );
}

function asksHistoricalQuestion(q) {
  return /(highest\s+(team\s+)?(score|total)|highest\s+individual|most\s+runs|most\s+wickets|top\s+run\s+scorer|top\s+scorer|top\s+wicket|best\s+(bowling\s+)?figures|best\s+bowler|previous\s+completed|last\s+completed|previous\s+match|last\s+match|all\s+stored|stored\s+matches|among\s+all|across\s+all|overall|history|historical|record|records|sabse\s+zyada|sabse\s+jyada|kis\s+team\s+ka\s+highest|kis\s+player\s+ne\s+sabse|kis\s+match\s+mein\s+sabse|pichla\s+match|pichle\s+match|stored\s+scorecard|all\s+completed|सबसे\s*ज़्यादा|सबसे\s*ज्यादा|उच्चतम|पिछला\s+मैच|पिछले\s+मैच|रिकॉर्ड|सभी\s+मैच)/i.test(
    q
  );
}

function asksUnsupportedExternalStat(text, allMatches = []) {
  const q = String(text || '');
  // Never block queries explicitly asking about stored/database records
  if (/\b(stored\s+match(?:es)?|stored\s+data|stored\s+scorecard|in\s+the\s+database|among\s+all\s+stored|across\s+all\s+stored)\b/i.test(q)) {
    return false;
  }
  // Career, format-average, historical-tournament, or external-player stat queries not stored in match DB
  const externalStatPattern =
    /\b(career|all[-\s]?time|lifetime|batting\s+average|batting\s+avg|bowling\s+average|bowling\s+avg|test\s+average|odi\s+average|t20i?\s+average|test\s+batting|odi\s+batting|test\s+bowling|odi\s+bowling|test\s+centur(?:y|ies)|odi\s+centur(?:y|ies)|test\s+wickets|odi\s+wickets|test\s+runs|odi\s+runs|world\s+cup|icc\s+ranking|ipl\s+(?:winner|trophy|champion))\b/i;
  if (externalStatPattern.test(q)) {
    return true;
  }
  // Year-specific historical queries referencing a 4-digit year not present in any stored match
  const yearMatches = q.match(/\b(1[89]\d{2}|20\d{2})\b/g);
  if (yearMatches && yearMatches.length > 0) {
    const storedYears = new Set(
      allMatches
        .filter((m) => m.scheduledAt)
        .map((m) => String(new Date(m.scheduledAt).getFullYear()))
    );
    if (yearMatches.some((y) => !storedYears.has(y))) {
      return true;
    }
  }
  return false;
}

function asksFollowUp(q) {
  return /^(and|aur|what\s+about|how\s+about|uska|uski|uske|usmein|that\s+innings|that\s+match|previous\s+over|last\s+over|and\s+the|who\s+scored\s+that|what\s+happened\s+next|next|same\s+match|in\s+that)\b/i.test(
    q.trim()
  );
}

/**
 * Build rich verified context for a single match from MongoDB.
 * Scopes balls strictly to the active cycle (`completedCycles.at(-1)?.endSeq ?? 0`)
 * so stale deliveries from earlier demo cycles never contaminate current-match stats.
 * Includes BOTH innings stats separately so follow-ups about either team work accurately.
 */
async function buildVerifiedContext(matchId) {
  const match = await Match.findById(matchId).lean();
  if (!match) {
    throw new HttpError(404, 'Match not found');
  }

  const currentCycle = match.currentCycle || 1;
  const completedCycles = Array.isArray(match.completedCycles) ? match.completedCycles : [];
  const cycleStartSeq =
    completedCycles.length > 0
      ? Number(completedCycles[completedCycles.length - 1]?.endSeq) || 0
      : 0;

  const rawBalls = await Ball.find({ matchId, seq: { $gt: cycleStartSeq } })
    .sort({ seq: 1 })
    .lean();
  const balls = rawBalls.filter((b) => (b.cycle ? b.cycle === currentCycle : true));
  const commentaries =
    balls.length > 0
      ? await Commentary.find({
          matchId,
          seq: { $gt: cycleStartSeq },
          status: 'completed',
        })
          .sort({ seq: -1 })
          .limit(10)
          .lean()
      : [];
  const commentaryBySeq = new Map(commentaries.map((c) => [c.seq, c.text]));

  const currentInnings = match.currentInnings;
  const battingKey = match.battingTeam || (currentInnings === 1 ? 'teamA' : 'teamB');
  const bowlingKey = battingKey === 'teamA' ? 'teamB' : 'teamA';
  const battingTeam = match[battingKey];
  const bowlingTeam = match[bowlingKey];

  const currentOvers = formatOvers(match.legalBalls);
  const currentRunRate = calculateRunRate(match.score, match.legalBalls);

  const buildOverSummary = (inn) => {
    const innBalls = balls.filter((b) => b.innings === inn);
    const overMap = new Map();
    for (const b of innBalls) {
      if (!overMap.has(b.over)) {
        overMap.set(b.over, { over: b.over, runs: 0, wickets: 0, legalBalls: 0, balls: [] });
      }
      const entry = overMap.get(b.over);
      entry.runs += b.totalRuns || 0;
      if (b.wicket?.isWicket) entry.wickets += 1;
      if (b.isLegal) entry.legalBalls += 1;
      entry.balls.push(b.displayLabel);
    }
    const oversArray = Array.from(overMap.values()).sort((a, b) => a.over - b.over);
    const completedOvers = oversArray.filter((o) => o.legalBalls >= 6);
    const lastCompletedOver = completedOvers.length > 0 ? completedOvers[completedOvers.length - 1] : null;
    const lastFive = completedOvers.slice(-5);
    const batStats = (match.battingStats || []).filter((b) => b.innings === inn);
    const bowlStats = (match.bowlingStats || []).filter((b) => b.innings === inn);
    const topBatter = batStats.length > 0 ? [...batStats].sort((a, b) => b.runs - a.runs || a.balls - b.balls)[0] : null;
    const bestBowler = bowlStats.length > 0 ? [...bowlStats].sort((a, b) => b.wickets - a.wickets || a.runsConceded - b.runsConceded)[0] : null;
    return {
      innings: inn,
      ballsCount: innBalls.length,
      totalRuns: innBalls.reduce((s, b) => s + (b.totalRuns || 0), 0),
      wickets: innBalls.filter((b) => b.wicket?.isWicket).length,
      fours: innBalls.filter((b) => b.runsOffBat === 4).length,
      sixes: innBalls.filter((b) => b.runsOffBat === 6).length,
      extras: innBalls.reduce(
        (acc, b) => {
          acc.wide += b.extras?.wide || 0;
          acc.noBall += b.extras?.noBall || 0;
          acc.bye += b.extras?.bye || 0;
          acc.legBye += b.extras?.legBye || 0;
          acc.total += b.extras?.total || 0;
          return acc;
        },
        { wide: 0, noBall: 0, bye: 0, legBye: 0, total: 0 }
      ),
      oversBreakdown: oversArray.map((o) => ({
        overNumber: o.over + 1,
        overIndex: o.over,
        runs: o.runs,
        wickets: o.wickets,
        legalBalls: o.legalBalls,
        balls: o.balls,
      })),
      lastCompletedOver: lastCompletedOver
        ? {
            overNumber: lastCompletedOver.over + 1,
            overIndex: lastCompletedOver.over,
            runs: lastCompletedOver.runs,
            wickets: lastCompletedOver.wickets,
            balls: lastCompletedOver.balls,
          }
        : null,
      lastFiveOvers: {
        count: lastFive.length,
        runs: lastFive.reduce((s, o) => s + o.runs, 0),
        wickets: lastFive.reduce((s, o) => s + o.wickets, 0),
      },
      topBatter: topBatter
        ? {
            name: topBatter.name,
            runs: topBatter.runs,
            balls: topBatter.balls,
            fours: topBatter.fours,
            sixes: topBatter.sixes,
            isOut: topBatter.isOut,
            strikeRate: topBatter.balls > 0 ? ((topBatter.runs / topBatter.balls) * 100).toFixed(2) : '0.00',
          }
        : null,
      bestBowler: bestBowler
        ? {
            name: bestBowler.name,
            wickets: bestBowler.wickets,
            runsConceded: bestBowler.runsConceded,
            overs: formatOvers(bestBowler.legalBalls),
            economy: calculateRunRate(bestBowler.runsConceded, bestBowler.legalBalls),
          }
        : null,
    };
  };

  const inn1 = buildOverSummary(1);
  const inn2 = buildOverSummary(2);
  const activeInn = currentInnings === 2 ? inn2 : inn1;
  const lastBall = balls.length > 0 ? balls[balls.length - 1] : null;

  let requiredRuns = null;
  let remainingBalls = null;
  let requiredRunRate = null;
  if (currentInnings === 2 && match.target !== null && match.status !== 'completed') {
    requiredRuns = Math.max(0, match.target - match.score);
    remainingBalls = Math.max(0, (match.maxOvers || 20) * 6 - match.legalBalls);
    requiredRunRate = remainingBalls > 0 ? ((requiredRuns / remainingBalls) * 6).toFixed(2) : null;
  }

  return {
    matchId: match._id,
    name: match.name,
    format: match.format,
    venue: match.venue,
    status: match.status,
    currentCycle,
    maxOvers: match.maxOvers || 20,
    scheduledAt: match.scheduledAt || null,
    scheduledAtIST: match.scheduledAt
      ? new Date(match.scheduledAt).toLocaleString('en-IN', {
          timeZone: 'Asia/Kolkata',
          weekday: 'short',
          day: 'numeric',
          month: 'short',
          year: 'numeric',
          hour: 'numeric',
          minute: '2-digit',
          hour12: true,
        }) + ' IST'
      : null,
    resultText: match.resultText,
    currentInnings,
    battingTeam: battingTeam?.name,
    battingShortName: battingTeam?.shortName,
    bowlingTeam: bowlingTeam?.name,
    bowlingShortName: bowlingTeam?.shortName,
    score: match.score,
    wickets: match.wickets,
    legalBalls: match.legalBalls,
    overs: currentOvers,
    currentOverIndex: getCurrentOverIndex(match.legalBalls),
    runRate: currentRunRate,
    target: match.target,
    requiredRuns,
    remainingBalls,
    requiredRunRate,
    currentPlayers: match.currentPlayers || null,
    roster: match.roster || null,
    battingStats: match.battingStats || [],
    bowlingStats: match.bowlingStats || [],
    totalBallsStored: balls.length,
    lastSeq: match.lastSeq,
    extras: activeInn.extras,
    boundaries: { fours: activeInn.fours, sixes: activeInn.sixes },
    teamA: {
      name: match.teamA.name,
      shortName: match.teamA.shortName,
      score: match.teamA.score,
      wickets: match.teamA.wickets,
      legalBalls: match.teamA.legalBalls,
      overs: formatOvers(match.teamA.legalBalls),
      runRate: calculateRunRate(match.teamA.score, match.teamA.legalBalls),
    },
    teamB: {
      name: match.teamB.name,
      shortName: match.teamB.shortName,
      score: match.teamB.score,
      wickets: match.teamB.wickets,
      legalBalls: match.teamB.legalBalls,
      overs: formatOvers(match.teamB.legalBalls),
      runRate: calculateRunRate(match.teamB.score, match.teamB.legalBalls),
    },
    innings1: inn1,
    innings2: inn2,
    totalWicketsInMatch: (match.teamA.wickets || 0) + (match.teamB.wickets || 0),
    lastBall: lastBall
      ? {
          seq: lastBall.seq,
          innings: lastBall.innings,
          overText: lastBall.overText,
          batsman: lastBall.batsman,
          bowler: lastBall.bowler,
          totalRuns: lastBall.totalRuns,
          runsOffBat: lastBall.runsOffBat,
          isLegal: lastBall.isLegal,
          displayLabel: lastBall.displayLabel,
          wicket: lastBall.wicket,
          description: lastBall.description,
          commentary: commentaryBySeq.get(lastBall.seq) || null,
        }
      : null,
    lastCompletedOver: activeInn.lastCompletedOver,
    lastFiveOvers: activeInn.lastFiveOvers,
    topBatter: activeInn.topBatter,
    bestBowler: activeInn.bestBowler,
  };
}

/**
 * Aggregate historical statistics across ALL stored matches in MongoDB.
 */
async function buildHistoricalContext(allMatches) {
  const summaries = allMatches.map((m) => ({
    matchId: m._id,
    name: m.name,
    format: m.format,
    status: m.status,
    scheduledAt: m.scheduledAt || null,
    scheduledAtIST: m.scheduledAt
      ? new Date(m.scheduledAt).toLocaleString('en-IN', {
          timeZone: 'Asia/Kolkata',
          weekday: 'short',
          day: 'numeric',
          month: 'short',
          year: 'numeric',
          hour: 'numeric',
          minute: '2-digit',
          hour12: true,
        }) + ' IST'
      : null,
    resultText: m.resultText,
    updatedAt: m.updatedAt,
    teamA: {
      name: m.teamA.name,
      shortName: m.teamA.shortName,
      score: m.teamA.score,
      wickets: m.teamA.wickets,
      overs: formatOvers(m.teamA.legalBalls),
      runRate: calculateRunRate(m.teamA.score, m.teamA.legalBalls),
    },
    teamB: {
      name: m.teamB.name,
      shortName: m.teamB.shortName,
      score: m.teamB.score,
      wickets: m.teamB.wickets,
      overs: formatOvers(m.teamB.legalBalls),
      runRate: calculateRunRate(m.teamB.score, m.teamB.legalBalls),
    },
    combinedRuns: (m.teamA.score || 0) + (m.teamB.score || 0),
    totalWickets: (m.teamA.wickets || 0) + (m.teamB.wickets || 0),
  }));

  // Highest team innings total across all stored matches (and archived completedCycles)
  let highestTeamScore = null;
  const matchNameById = new Map(allMatches.map((m) => [m._id, m.name]));
  for (const m of allMatches) {
    for (const side of ['teamA', 'teamB']) {
      const t = m[side];
      if (!t || (t.legalBalls === 0 && t.score === 0)) continue;
      if (!highestTeamScore || t.score > highestTeamScore.score) {
        highestTeamScore = {
          team: t.name,
          score: t.score,
          wickets: t.wickets,
          overs: formatOvers(t.legalBalls),
          matchId: m._id,
          matchName: m.name,
          status: m.status,
        };
      }
    }
    for (const cyc of m.completedCycles || []) {
      for (const side of ['teamA', 'teamB']) {
        const t = cyc[side];
        if (!t || (t.legalBalls === 0 && t.score === 0)) continue;
        if (!highestTeamScore || t.score > highestTeamScore.score) {
          highestTeamScore = {
            team: t.name,
            score: t.score,
            wickets: t.wickets,
            overs: formatOvers(t.legalBalls || 0),
            matchId: m._id,
            matchName: `${m.name} (Cycle ${cyc.cycle})`,
            status: 'completed',
          };
        }
      }
    }
  }

  // Highest combined match total
  const highestMatchTotal =
    summaries.filter((s) => s.combinedRuns > 0).sort((a, b) => b.combinedRuns - a.combinedRuns)[0] ||
    null;

  // Individual batting scores & cumulative runs across all stored scorecards
  // Deduplicate by (matchId, cycle, innings, name) while also incorporating Ball records
  // from archived completedCycles so reset demo innings are not lost.
  const batEntries = new Map();
  const bowlEntries = new Map();

  const recordBat = (entry) => {
    const key = `${entry.matchId}:${entry.cycle}:${entry.innings}:${normalizeText(entry.name)}`;
    const prev = batEntries.get(key);
    if (!prev || entry.runs > prev.runs || (entry.runs === prev.runs && entry.balls >= prev.balls)) {
      batEntries.set(key, entry);
    }
  };
  const recordBowl = (entry) => {
    const key = `${entry.matchId}:${entry.cycle}:${entry.innings}:${normalizeText(entry.name)}`;
    const prev = bowlEntries.get(key);
    if (
      !prev ||
      entry.wickets > prev.wickets ||
      (entry.wickets === prev.wickets && entry.legalBalls >= prev.legalBalls)
    ) {
      bowlEntries.set(key, entry);
    }
  };

  for (const m of allMatches) {
    const cyc = m.currentCycle || 1;
    for (const b of m.battingStats || []) {
      if (!b || !b.name) continue;
      recordBat({
        name: b.name,
        runs: b.runs || 0,
        balls: b.balls || 0,
        fours: b.fours || 0,
        sixes: b.sixes || 0,
        isOut: Boolean(b.isOut),
        matchId: m._id,
        matchName: m.name,
        cycle: cyc,
        innings: b.innings || 1,
      });
    }
    for (const bw of m.bowlingStats || []) {
      if (!bw || !bw.name) continue;
      recordBowl({
        name: bw.name,
        wickets: bw.wickets || 0,
        runsConceded: bw.runsConceded || 0,
        legalBalls: bw.legalBalls || 0,
        matchId: m._id,
        matchName: m.name,
        cycle: cyc,
        innings: bw.innings || 1,
      });
    }
  }

  // Merge historical Ball aggregations (covers archived cycles whose Match.battingStats were reset)
  try {
    const [ballBats, ballBowls] = await Promise.all([
      Ball.aggregate([
        {
          $group: {
            _id: {
              matchId: '$matchId',
              cycle: { $ifNull: ['$cycle', 1] },
              innings: '$innings',
              name: '$batsman',
            },
            runs: { $sum: { $ifNull: ['$runsOffBat', 0] } },
            balls: {
              $sum: {
                $cond: [{ $gt: [{ $ifNull: ['$extras.wide', 0] }, 0] }, 0, 1],
              },
            },
            fours: { $sum: { $cond: [{ $eq: ['$runsOffBat', 4] }, 1, 0] } },
            sixes: { $sum: { $cond: [{ $eq: ['$runsOffBat', 6] }, 1, 0] } },
            outs: {
              $sum: {
                $cond: [
                  {
                    $and: [
                      { $eq: ['$wicket.isWicket', true] },
                      { $eq: [{ $ifNull: ['$wicket.playerOut', '$batsman'] }, '$batsman'] },
                    ],
                  },
                  1,
                  0,
                ],
              },
            },
          },
        },
      ]),
      Ball.aggregate([
        {
          $group: {
            _id: {
              matchId: '$matchId',
              cycle: { $ifNull: ['$cycle', 1] },
              innings: '$innings',
              name: '$bowler',
            },
            wickets: {
              $sum: {
                $cond: [
                  {
                    $and: [
                      { $eq: ['$wicket.isWicket', true] },
                      { $ne: ['$wicket.kind', 'run out'] },
                    ],
                  },
                  1,
                  0,
                ],
              },
            },
            legalBalls: { $sum: { $cond: ['$isLegal', 1, 0] } },
            runsConceded: {
              $sum: {
                $add: [
                  { $ifNull: ['$runsOffBat', 0] },
                  { $ifNull: ['$extras.wide', 0] },
                  { $ifNull: ['$extras.noBall', 0] },
                ],
              },
            },
          },
        },
      ]),
    ]);

    for (const bb of ballBats) {
      if (!bb._id?.name || !matchNameById.has(bb._id.matchId)) continue;
      recordBat({
        name: bb._id.name,
        runs: bb.runs || 0,
        balls: bb.balls || 0,
        fours: bb.fours || 0,
        sixes: bb.sixes || 0,
        isOut: (bb.outs || 0) > 0,
        matchId: bb._id.matchId,
        matchName: matchNameById.get(bb._id.matchId),
        cycle: bb._id.cycle || 1,
        innings: bb._id.innings || 1,
      });
    }
    for (const bw of ballBowls) {
      if (!bw._id?.name || !matchNameById.has(bw._id.matchId)) continue;
      recordBowl({
        name: bw._id.name,
        wickets: bw.wickets || 0,
        runsConceded: bw.runsConceded || 0,
        legalBalls: bw.legalBalls || 0,
        matchId: bw._id.matchId,
        matchName: matchNameById.get(bw._id.matchId),
        cycle: bw._id.cycle || 1,
        innings: bw._id.innings || 1,
      });
    }
  } catch {
    // Non-fatal fallback: Match.battingStats/bowlingStats already populated above
  }

  let highestIndividualScore = null;
  const playerTotals = new Map();
  let bestBowlingFigures = null;
  const bowlerTotals = new Map();

  for (const b of batEntries.values()) {
    if (
      !highestIndividualScore ||
      b.runs > highestIndividualScore.runs ||
      (b.runs === highestIndividualScore.runs && b.balls < highestIndividualScore.balls)
    ) {
      highestIndividualScore = {
        name: b.name,
        runs: b.runs,
        balls: b.balls,
        fours: b.fours,
        sixes: b.sixes,
        isOut: b.isOut,
        matchId: b.matchId,
        matchName: b.matchName,
        cycle: b.cycle,
        innings: b.innings,
      };
    }
    const prev = playerTotals.get(b.name) || {
      name: b.name,
      totalRuns: 0,
      balls: 0,
      inningsCount: 0,
      matches: new Set(),
    };
    prev.totalRuns += b.runs || 0;
    prev.balls += b.balls || 0;
    prev.inningsCount += 1;
    prev.matches.add(b.matchName);
    playerTotals.set(b.name, prev);
  }

  for (const bw of bowlEntries.values()) {
    if (
      !bestBowlingFigures ||
      bw.wickets > bestBowlingFigures.wickets ||
      (bw.wickets === bestBowlingFigures.wickets && bw.runsConceded < bestBowlingFigures.runsConceded)
    ) {
      bestBowlingFigures = {
        name: bw.name,
        wickets: bw.wickets,
        runsConceded: bw.runsConceded,
        overs: formatOvers(bw.legalBalls),
        economy: calculateRunRate(bw.runsConceded, bw.legalBalls),
        matchId: bw.matchId,
        matchName: bw.matchName,
        cycle: bw.cycle,
        innings: bw.innings,
      };
    }
    const prev = bowlerTotals.get(bw.name) || {
      name: bw.name,
      totalWickets: 0,
      runsConceded: 0,
      legalBalls: 0,
      inningsCount: 0,
    };
    prev.totalWickets += bw.wickets || 0;
    prev.runsConceded += bw.runsConceded || 0;
    prev.legalBalls += bw.legalBalls || 0;
    prev.inningsCount += 1;
    bowlerTotals.set(bw.name, prev);
  }

  const mostRunsPlayer =
    playerTotals.size > 0
      ? Array.from(playerTotals.values())
          .sort((a, b) => b.totalRuns - a.totalRuns || a.balls - b.balls)
          .slice(0, 3)
          .map((p) => ({
            name: p.name,
            totalRuns: p.totalRuns,
            balls: p.balls,
            inningsCount: p.inningsCount,
            matchesCount: p.matches.size,
          }))[0]
      : null;

  const mostWicketsBowler =
    bowlerTotals.size > 0
      ? Array.from(bowlerTotals.values())
          .sort((a, b) => b.totalWickets - a.totalWickets || a.runsConceded - b.runsConceded)
          .map((bw) => ({
            name: bw.name,
            totalWickets: bw.totalWickets,
            runsConceded: bw.runsConceded,
            overs: formatOvers(bw.legalBalls),
            economy: calculateRunRate(bw.runsConceded, bw.legalBalls),
            inningsCount: bw.inningsCount,
          }))[0]
      : null;

  const completedMatches = summaries
    .filter((s) => s.status === 'completed')
    .sort((a, b) => new Date(b.updatedAt || 0) - new Date(a.updatedAt || 0));

  const lastCompletedMatch = completedMatches[0] || null;
  const liveMatches = summaries.filter((s) => s.status === 'live');
  const upcomingMatches = summaries
    .filter((s) => s.status === 'upcoming')
    .sort((a, b) => new Date(a.scheduledAt || 0) - new Date(b.scheduledAt || 0));

  return {
    totalStoredMatches: allMatches.length,
    liveMatchesCount: liveMatches.length,
    upcomingMatchesCount: upcomingMatches.length,
    completedMatchesCount: completedMatches.length,
    highestTeamScore,
    highestMatchTotal: highestMatchTotal
      ? {
          matchName: highestMatchTotal.name,
          matchId: highestMatchTotal.matchId,
          combinedRuns: highestMatchTotal.combinedRuns,
          teamA: `${highestMatchTotal.teamA.name} ${highestMatchTotal.teamA.score}/${highestMatchTotal.teamA.wickets}`,
          teamB: `${highestMatchTotal.teamB.name} ${highestMatchTotal.teamB.score}/${highestMatchTotal.teamB.wickets}`,
        }
      : null,
    highestIndividualScore,
    mostRunsPlayer,
    bestBowlingFigures,
    mostWicketsBowler,
    lastCompletedMatch,
    liveMatches,
    upcomingMatches,
    completedMatches,
  };
}

/**
 * Deterministic backend lookup helpers — guaranteed accurate without Gemini.
 */
function getKnownPlayerNamesFromCtx(ctx) {
  const names = new Set();
  for (const list of [
    ctx?.roster?.teamA,
    ctx?.roster?.teamB,
    ctx?.roster?.bowlersA,
    ctx?.roster?.bowlersB,
  ]) {
    if (Array.isArray(list)) list.forEach((n) => n && names.add(String(n).trim()));
  }
  for (const b of ctx?.battingStats || []) if (b?.name) names.add(b.name.trim());
  for (const bw of ctx?.bowlingStats || []) if (bw?.name) names.add(bw.name.trim());
  if (ctx?.currentPlayers?.striker) names.add(ctx.currentPlayers.striker.trim());
  if (ctx?.currentPlayers?.nonStriker) names.add(ctx.currentPlayers.nonStriker.trim());
  if (ctx?.currentPlayers?.bowler) names.add(ctx.currentPlayers.bowler.trim());
  return Array.from(names);
}

function findMentionedPlayer(question, knownNames) {
  const qNorm = normalizeText(question);
  const qTokens = new Set(qNorm.split(' ').filter(Boolean));
  const ambiguousLastNames = new Set(['singh', 'sharma', 'kumar', 'khan', 'ali', 'patel', 'shah', 'smith', 'taylor', 'marsh', 'green', 'white', 'brown', 'king', 'head', 'stokes']);

  // Prefer full-name matches first
  const sorted = [...knownNames].sort((a, b) => b.length - a.length);
  for (const name of sorted) {
    const nNorm = normalizeText(name);
    if (!nNorm) continue;
    if (qNorm.includes(nNorm)) return name;
  }
  // Then unambiguous single last-name / unique token matches (>= 4 chars)
  for (const name of sorted) {
    const parts = normalizeText(name).split(' ').filter((p) => p.length >= 4);
    const last = parts[parts.length - 1];
    if (last && !ambiguousLastNames.has(last) && qTokens.has(last)) {
      return name;
    }
  }
  return null;
}

/**
 * Detect if the user asks about a specific unknown player (e.g., "Shane Warne", "Sachin Tendulkar")
 * not present in the squad/stored stats so we explicitly refuse instead of returning team stats.
 */
function hasUnknownPlayerMention(question, knownNames) {
  const q = String(question || '').trim();
  const knownNorm = knownNames.map((n) => normalizeText(n)).filter(Boolean);
  const knownTokens = new Set(knownNorm.flatMap((n) => n.split(' ')));

  // Skip words commonly capitalized at start/inside cricket questions
  const stopWords = new Set([
    'what', 'which', 'who', 'when', 'where', 'how', 'why', 'tell', 'show', 'give', 'find', 'check',
    'current', 'live', 'upcoming', 'completed', 'previous', 'last', 'next', 'match', 'matches',
    'score', 'runs', 'run', 'rate', 'wicket', 'wickets', 'over', 'overs', 'ball', 'balls', 'team',
    'india', 'australia', 'england', 'pakistan', 'south', 'africa', 'new', 'zealand', 'sri', 'lanka',
    'west', 'indies', 'bangladesh', 'afghanistan', 'mumbai', 'chennai', 'indians', 'super', 'kings',
    'royal', 'challengers', 'bangalore', 'kolkata', 'knight', 'riders', 'delhi', 'capitals',
    'rajasthan', 'royals', 'punjab', 'sunrisers', 'hyderabad', 'gujarat', 'titans', 'lucknow',
    'giants', 'innings', 'batting', 'bowling', 'batter', 'bowler', 'striker', 'highest', 'most',
    'best', 'top', 'scorer', 'total', 'target', 'chase', 'krikbuzz', 'stored', 'data', 'stats',
    'status', 'summary', 'result', 'today', 'yesterday', 'abhi', 'batao', 'kitne', 'kitna', 'kaun',
    'kaise', 'kahan', 'kaisa', 'sabse', 'zyada', 'jyada', 'mein', 'aur', 'hai', 'hain', 'tha',
    'kar', 'rahe', 'raha', 'please', 'sir', 'bro', 'all', 'the', 'for', 'did', 'has', 'have', 'was',
    'test', 'odi', 't20', 't20i', 'ipl', 'icc', 'drs', 'lbw', 'powerplay', 'super', 'free', 'hit',
  ]);

  // Match two-word proper names like "Shane Warne" or "Ricky Ponting"
  const pairs = q.match(/\b([A-Z][a-z]{2,})\s+([A-Z][a-z]{2,})\b/g) || [];
  for (const pair of pairs) {
    const words = pair.toLowerCase().split(/\s+/);
    if (words.every((w) => stopWords.has(w))) continue;
    const pairNorm = normalizeText(pair);
    if (knownNorm.some((kn) => kn.includes(pairNorm) || pairNorm.includes(kn))) continue;
    if (words.every((w) => knownTokens.has(w))) continue;
    // Unknown proper name (not a team/common phrase)
    if (words.some((w) => !stopWords.has(w))) {
      return pair;
    }
  }

  // Also catch lowercase well-known non-squad asks like "shane warne kitne wicket"
  const knownExternalPlayers = [
    'shane warne', 'sachin tendulkar', 'donald bradman', 'don bradman', 'ricky ponting',
    'brian lara', 'muttiah muralitharan', 'wasim akram', 'viv richards', 'glenn mcgrath',
    'jacques kallis', 'ms dhoni', 'mahendra singh dhoni', 'ab de villiers', 'brendon mccullum',
    'kumar sangakkara', 'rahul dravid', 'sourav ganguly', 'kapil dev', 'sunil gavaskar',
  ];
  const qNorm = normalizeText(q);
  for (const ext of knownExternalPlayers) {
    if (qNorm.includes(ext) && !knownNorm.some((kn) => kn.includes(ext))) {
      return ext;
    }
  }

  return null;
}

function batterStats(name, ctx) {
  const nNorm = normalizeText(name);
  const rows = (ctx?.battingStats || []).filter((b) => normalizeText(b.name) === nNorm);
  if (rows.length === 0) return null;
  const latest = rows[rows.length - 1];
  return {
    name: latest.name,
    innings: latest.innings,
    runs: latest.runs || 0,
    balls: latest.balls || 0,
    fours: latest.fours || 0,
    sixes: latest.sixes || 0,
    isOut: Boolean(latest.isOut),
    dismissalText: latest.dismissalText || (latest.isOut ? 'out' : 'not out'),
    strikeRate: latest.balls > 0 ? ((latest.runs / latest.balls) * 100).toFixed(2) : '0.00',
  };
}

function bowlerStats(name, ctx) {
  const nNorm = normalizeText(name);
  const rows = (ctx?.bowlingStats || []).filter((bw) => normalizeText(bw.name) === nNorm);
  if (rows.length === 0) return null;
  const latest = rows[rows.length - 1];
  return {
    name: latest.name,
    innings: latest.innings,
    wickets: latest.wickets || 0,
    runsConceded: latest.runsConceded || 0,
    legalBalls: latest.legalBalls || 0,
    overs: formatOvers(latest.legalBalls || 0),
    economy: calculateRunRate(latest.runsConceded || 0, latest.legalBalls || 0),
  };
}

function topScorer(scope, teamObj, hist, ctx) {
  if (scope === 'all' && hist) {
    return hist.highestIndividualScore || hist.mostRunsPlayer || null;
  }
  if (!ctx) return null;
  let pool = [...(ctx.battingStats || [])];
  if (teamObj && ctx.roster) {
    const isTeamA = normalizeText(teamObj.name) === normalizeText(ctx.teamA?.name);
    const squad = new Set(
      (isTeamA ? ctx.roster.teamA : ctx.roster.teamB || []).map((n) => normalizeText(n))
    );
    pool = pool.filter((b) => squad.has(normalizeText(b.name)));
  }
  if (pool.length === 0) return null;
  const best = pool.sort((a, b) => (b.runs || 0) - (a.runs || 0) || (a.balls || 0) - (b.balls || 0))[0];
  return {
    name: best.name,
    runs: best.runs || 0,
    balls: best.balls || 0,
    fours: best.fours || 0,
    sixes: best.sixes || 0,
    isOut: Boolean(best.isOut),
    innings: best.innings,
    strikeRate: best.balls > 0 ? ((best.runs / best.balls) * 100).toFixed(2) : '0.00',
  };
}

function mostWickets(scope, hist, ctx) {
  if (scope === 'all' && hist) {
    return hist.bestBowlingFigures || hist.mostWicketsBowler || null;
  }
  if (!ctx) return null;
  const pool = [...(ctx.bowlingStats || [])];
  if (pool.length === 0) return null;
  const best = pool.sort(
    (a, b) => (b.wickets || 0) - (a.wickets || 0) || (a.runsConceded || 0) - (b.runsConceded || 0)
  )[0];
  if (!best || (best.legalBalls === 0 && best.wickets === 0)) return null;
  return {
    name: best.name,
    wickets: best.wickets || 0,
    runsConceded: best.runsConceded || 0,
    overs: formatOvers(best.legalBalls || 0),
    economy: calculateRunRate(best.runsConceded || 0, best.legalBalls || 0),
    innings: best.innings,
  };
}

function overRuns(innings, overNumber, ctx) {
  const innSummary = innings === 2 ? ctx?.innings2 : ctx?.innings1;
  const breakdown = innSummary?.oversBreakdown || [];
  return breakdown.find((o) => o.overNumber === overNumber) || null;
}

function chaseStatus(ctx) {
  if (!ctx || ctx.currentInnings !== 2 || ctx.target === null || ctx.target === undefined) {
    return null;
  }
  return {
    battingTeam: ctx.battingTeam,
    target: ctx.target,
    score: ctx.score,
    wickets: ctx.wickets,
    requiredRuns: ctx.requiredRuns ?? Math.max(0, ctx.target - ctx.score),
    remainingBalls: ctx.remainingBalls ?? Math.max(0, (ctx.maxOvers || 20) * 6 - ctx.legalBalls),
    requiredRunRate: ctx.requiredRunRate,
  };
}

function currentScore(ctx) {
  if (!ctx) return null;
  return {
    name: ctx.name,
    status: ctx.status,
    battingTeam: ctx.battingTeam,
    score: ctx.score,
    wickets: ctx.wickets,
    overs: ctx.overs,
    runRate: ctx.runRate,
    teamA: ctx.teamA,
    teamB: ctx.teamB,
    resultText: ctx.resultText,
  };
}

function lastBallLookup(ctx) {
  return ctx?.lastBall || null;
}

/**
 * Deterministic verified fallback for historical questions.
 */
function answerHistoricalFallback(question, hist, lang) {
  const q = question.toLowerCase();

  const asksForPlayer = /\b(who|player|batter|batsman|individual|scorer|kis\s+player|kisne)\b/i.test(q);
  if (!asksForPlayer && /(highest\s+(team\s+)?(score|total)|kis\s+team\s+ka\s+(highest|sabse\s+zyada)|kis\s+match\s+mein\s+sabse\s+(zyada|jyada)|sabse\s+(zyada|jyada)\s+(team\s+)?(score|total|runs?\s+bane)|highest\s+total|सबसे\s*ज़्यादा.*स्कोर|सबसे\s*ज्यादा.*स्कोर|उच्चतम.*स्कोर)/.test(q)) {
    if (/(match\s+total|combined|kis\s+match\s+mein)/.test(q) && hist.highestMatchTotal) {
      const hm = hist.highestMatchTotal;
      return lang === 'hinglish'
        ? `Sabse zyada combined runs ${hm.matchName} mein bane: ${hm.combinedRuns} runs (${hm.teamA} & ${hm.teamB}).`
        : `The highest combined match total among stored matches is ${hm.combinedRuns} runs in ${hm.matchName} (${hm.teamA} & ${hm.teamB}).`;
    }
    if (!hist.highestTeamScore) return getUnavailableMsg(lang);
    const h = hist.highestTeamScore;
    if (lang === 'hindi') {
      return `सभी संग्रहीत मैचों में सबसे ज़्यादा टीम स्कोर ${h.team} का है: ${h.score}/${h.wickets} (${h.overs} ओवर) — ${h.matchName}।`;
    }
    if (lang === 'hinglish') {
      return `Sabhi stored matches mein highest team score ${h.team} ka hai: ${h.score}/${h.wickets} (${h.overs} ov) — ${h.matchName}.`;
    }
    return `${h.team} has the highest team score among stored matches: ${h.score}/${h.wickets} (${h.overs} ov) in ${h.matchName}.`;
  }

  if (/(highest\s+individual|top\s+scorer|top\s+run\s+scorer|highest\s+score|most\s+runs|sabse\s+zyada\s+run|sabse\s+jyada\s+run|सबसे\s*ज़्यादा\s*रन|सबसे\s*ज्यादा\s*रन)/.test(q)) {
    // Distinguish cumulative ("most runs across/all stored") vs highest individual score ("top scorer", "highest individual")
    const wantsCumulative = /\b(total|cumulative|overall|combined|most\s+runs\s+(across|in\s+all))\b/.test(q);
    const p = wantsCumulative
      ? hist.mostRunsPlayer || hist.highestIndividualScore
      : hist.highestIndividualScore || hist.mostRunsPlayer;
    if (!p) return getUnavailableMsg(lang);
    if (p.totalRuns !== undefined) {
      if (lang === 'hindi') {
        return `संग्रहीत स्कोरकार्ड में ${p.name} ने सबसे ज़्यादा ${p.totalRuns} रन बनाए हैं (${p.inningsCount} पारियाँ, ${p.balls} गेंदें)।`;
      }
      if (lang === 'hinglish') {
        return `Stored scorecards mein ${p.name} ne sabse zyada ${p.totalRuns} run banaye hain (${p.inningsCount} innings, ${p.balls} balls).`;
      }
      return `${p.name} has scored the most runs across stored scorecards with ${p.totalRuns} runs in ${p.inningsCount} innings (${p.balls} balls).`;
    }
    if (lang === 'hindi') {
      return `सभी संग्रहीत मैचों में सबसे ज़्यादा व्यक्तिगत स्कोर ${p.name} का है: ${p.runs}${p.isOut ? '' : '*'} (${p.balls} गेंदें) — ${p.matchName}।`;
    }
    if (lang === 'hinglish') {
      return `Sabhi stored matches mein top individual scorer ${p.name} hain: ${p.runs}${p.isOut ? '' : '*'} (${p.balls} balls) — ${p.matchName}.`;
    }
    return `${p.name} has the highest individual score among all stored matches: ${p.runs}${p.isOut ? '' : '*'} (${p.balls} balls) in ${p.matchName}.`;
  }

  if (/(best\s+(bowling\s+)?figures|most\s+wickets|sabse\s+zyada\s+wicket|sabse\s+jyada\s+wicket|best\s+bowler|सबसे\s*ज़्यादा\s*विकेट)/.test(q)) {
    const bw = hist.bestBowlingFigures;
    if (!bw) return getUnavailableMsg(lang);
    if (lang === 'hinglish') {
      return `Sabhi stored matches mein best bowling figures ${bw.name} ke hain: ${bw.wickets}/${bw.runsConceded} (${bw.overs} ov, economy ${bw.economy}) — ${bw.matchName}.`;
    }
    return `${bw.name} has the best bowling figures among stored matches: ${bw.wickets}/${bw.runsConceded} (${bw.overs} ov, economy ${bw.economy}) in ${bw.matchName}.`;
  }

  if (/(previous\s+completed|last\s+completed|pichla\s+match|pichle\s+match|kaun\s+jeeta)/.test(q)) {
    const m = hist.lastCompletedMatch;
    if (!m) return getUnavailableMsg(lang);
    if (/wicket/.test(q)) {
      return `In the last completed match (${m.name}), a total of ${m.totalWickets} wickets fell (${m.teamA.name} ${m.teamA.score}/${m.teamA.wickets}, ${m.teamB.name} ${m.teamB.score}/${m.teamB.wickets}). Result: ${m.resultText || 'Completed'}.`;
    }
    return `Last completed match: ${m.name} — ${m.teamA.name} ${m.teamA.score}/${m.teamA.wickets} (${m.teamA.overs} ov) vs ${m.teamB.name} ${m.teamB.score}/${m.teamB.wickets} (${m.teamB.overs} ov). Result: ${m.resultText || 'Completed'}.`;
  }

  return getUnavailableMsg(lang);
}

/**
 * Deterministic verified fallback for a single match context.
 * Uses dedicated lookup functions (`batterStats`, `bowlerStats`, `topScorer`,
 * `mostWickets`, `overRuns`, `chaseStatus`, `currentScore`, `lastBallLookup`)
 * and validates player names against the match squad before answering.
 */
function answerSingleMatchFallback(question, ctx, lang) {
  const q = question.toLowerCase();
  const knownNames = getKnownPlayerNamesFromCtx(ctx);

  // 1. Specific player lookup (e.g., "Virat Kohli score?", "Bumrah kitne wicket?")
  const mentionedPlayer = findMentionedPlayer(question, knownNames);
  if (mentionedPlayer) {
    const wantsBowling = /\b(wicket|wickets|bowling|overs?|economy|econ|conceded|figures|gira|gire)\b/i.test(q);
    if (wantsBowling) {
      const bw = bowlerStats(mentionedPlayer, ctx);
      if (bw) {
        return lang === 'hinglish'
          ? `${bw.name} ne ${ctx.name} (Innings ${bw.innings}) mein ${bw.wickets} wicket liye hain (${bw.runsConceded} runs, ${bw.overs} ov, economy ${bw.economy}).`
          : lang === 'hindi'
          ? `${bw.name} ने ${ctx.name} (पारी ${bw.innings}) में ${bw.wickets} विकेट लिए हैं (${bw.runsConceded} रन, ${bw.overs} ओवर, इकॉनमी ${bw.economy})।`
          : `${bw.name} has taken ${bw.wickets} wicket${bw.wickets !== 1 ? 's' : ''} for ${bw.runsConceded} runs in ${bw.overs} overs (economy ${bw.economy}) in ${ctx.name}.`;
      }
    }
    const bat = batterStats(mentionedPlayer, ctx);
    if (bat) {
      return lang === 'hinglish'
        ? `${bat.name} ne ${ctx.name} (Innings ${bat.innings}) mein ${bat.runs}${bat.isOut ? '' : '*'} runs banaye hain (${bat.balls} balls, ${bat.fours}x4, ${bat.sixes}x6, SR ${bat.strikeRate}, ${bat.dismissalText}).`
        : lang === 'hindi'
        ? `${bat.name} ने ${ctx.name} (पारी ${bat.innings}) में ${bat.runs}${bat.isOut ? '' : '*'} रन बनाए हैं (${bat.balls} गेंदें, ${bat.fours} चौके, ${bat.sixes} छक्के, स्ट्राइक रेट ${bat.strikeRate})।`
        : `${bat.name} has scored ${bat.runs}${bat.isOut ? '' : '*'} off ${bat.balls} balls (${bat.fours}x4, ${bat.sixes}x6, SR ${bat.strikeRate}, ${bat.dismissalText}) in ${ctx.name}.`;
    }
    const bwFallback = bowlerStats(mentionedPlayer, ctx);
    if (bwFallback) {
      return lang === 'hinglish'
        ? `${bwFallback.name} ne ${ctx.name} (Innings ${bwFallback.innings}) mein ${bwFallback.wickets} wicket liye hain (${bwFallback.runsConceded} runs, ${bwFallback.overs} ov, economy ${bwFallback.economy}).`
        : `${bwFallback.name} has taken ${bwFallback.wickets} wicket${bwFallback.wickets !== 1 ? 's' : ''} for ${bwFallback.runsConceded} runs in ${bwFallback.overs} overs (economy ${bwFallback.economy}) in ${ctx.name}.`;
    }
    // Player is in squad but hasn't batted or bowled yet in the current cycle
    return lang === 'hinglish'
      ? `${mentionedPlayer} is match squad mein hain, lekin abhi tak is cycle mein unhone batting ya bowling nahi ki hai.`
      : `${mentionedPlayer} is in the ${ctx.name} squad, but has not batted or bowled yet in the current cycle.`;
  }

  // 2. Reject unknown players (e.g., "Shane Warne") — NEVER substitute team score!
  const unknownPlayer = hasUnknownPlayerMention(question, knownNames);
  if (unknownPlayer) {
    return getUnavailableMsg(lang);
  }

  // Check if user specifically asked about teamA or teamB
  const mentionsA = teamMatchesQuery(ctx.teamA, normalizeText(question));
  const mentionsB = teamMatchesQuery(ctx.teamB, normalizeText(question));

  // 3. Specific over number lookup (e.g., "Over 3 mein kitne run bane?", "3rd over runs")
  const overNumMatch = q.match(/\bover\s+(\d{1,2})\b|\b(\d{1,2})(?:st|nd|rd|th)\s+over\b/i);
  if (overNumMatch) {
    const ovNum = Number.parseInt(overNumMatch[1] || overNumMatch[2], 10);
    const innHint = /\b(1st|first|innings\s*1|inn\s*1)\b/i.test(q)
      ? 1
      : /\b(2nd|second|innings\s*2|inn\s*2)\b/i.test(q)
      ? 2
      : ctx.currentInnings;
    const ov = overRuns(innHint, ovNum, ctx);
    if (!ov) return getUnavailableMsg(lang);
    return lang === 'hinglish'
      ? `${ctx.name} ke Innings ${innHint}, Over ${ov.overNumber} mein ${ov.runs} run bane aur ${ov.wickets} wicket gire (${ov.balls.join(', ')}).`
      : `In ${ctx.name} (Innings ${innHint}, Over ${ov.overNumber}), ${ov.runs} run${ov.runs !== 1 ? 's' : ''} were scored and ${ov.wickets} wicket${ov.wickets !== 1 ? 's' : ''} fell (${ov.balls.join(', ')}).`;
  }

  // 4. Chase status / target / required run rate
  if (/\b(target|chase|chasing|need|needs|required|rrr|kitne\s+run\s+chahiye|kitni\s+ball)\b/i.test(q)) {
    const cs = chaseStatus(ctx);
    if (!cs) {
      if (ctx.currentInnings === 1) {
        return lang === 'hinglish'
          ? `${ctx.name} mein abhi 1st innings chal rahi hai (${ctx.battingTeam} ${ctx.score}/${ctx.wickets} in ${ctx.overs} ov). Target 2nd innings mein set hoga.`
          : `${ctx.name} is still in the 1st innings (${ctx.battingTeam} ${ctx.score}/${ctx.wickets} in ${ctx.overs} overs), so no chase target has been set yet.`;
      }
      return getUnavailableMsg(lang);
    }
    return lang === 'hinglish'
      ? `${cs.battingTeam} ko ${cs.remainingBalls} balls mein ${cs.requiredRuns} run chahiye (Target ${cs.target}, RRR ${cs.requiredRunRate || '—'}).`
      : `${cs.battingTeam} need ${cs.requiredRuns} run${cs.requiredRuns !== 1 ? 's' : ''} in ${cs.remainingBalls} ball${cs.remainingBalls !== 1 ? 's' : ''} (Target ${cs.target}, RRR ${cs.requiredRunRate || '—'}).`;
  }

  // 5. Run rate
  if (/run\s*rate|\bcrr\b/.test(q)) {
    if (mentionsA && !mentionsB) {
      return lang === 'hinglish'
        ? `${ctx.teamA.name} ka run rate ${ctx.name} mein ${ctx.teamA.runRate} hai (${ctx.teamA.score}/${ctx.teamA.wickets} in ${ctx.teamA.overs} ov).`
        : `${ctx.teamA.name}'s run rate in ${ctx.name} is ${ctx.teamA.runRate} (${ctx.teamA.score}/${ctx.teamA.wickets} in ${ctx.teamA.overs} overs).`;
    }
    if (mentionsB && !mentionsA) {
      return lang === 'hinglish'
        ? `${ctx.teamB.name} ka run rate ${ctx.name} mein ${ctx.teamB.runRate} hai (${ctx.teamB.score}/${ctx.teamB.wickets} in ${ctx.teamB.overs} ov).`
        : `${ctx.teamB.name}'s run rate in ${ctx.name} is ${ctx.teamB.runRate} (${ctx.teamB.score}/${ctx.teamB.wickets} in ${ctx.teamB.overs} overs).`;
    }
    if (ctx.legalBalls === 0) {
      return `Current score is ${ctx.score}/${ctx.wickets} in ${ctx.overs} overs, so run rate is not yet available.`;
    }
    return lang === 'hinglish'
      ? `${ctx.battingTeam} ka current run rate ${ctx.runRate} hai (${ctx.score}/${ctx.wickets} in ${ctx.overs} ov).`
      : `The current run rate is ${ctx.runRate} runs per over (${ctx.battingTeam} ${ctx.score}/${ctx.wickets} in ${ctx.overs} overs).`;
  }

  // 6. Last completed over
  if (/last\s+over|previous\s+over|pichla\s+over/.test(q)) {
    const o = ctx.lastCompletedOver;
    if (!o) return getUnavailableMsg(lang);
    return lang === 'hinglish'
      ? `${ctx.name} ke last completed over (Over ${o.overNumber}) mein ${o.runs} run bane aur ${o.wickets} wicket gire (${o.balls.join(', ')}).`
      : `In the last completed over (Over ${o.overNumber}) of ${ctx.name}, ${o.runs} run${o.runs !== 1 ? 's' : ''} were scored and ${o.wickets} wicket${o.wickets !== 1 ? 's' : ''} fell (${o.balls.join(', ')}).`;
  }

  // 7. Last / previous ball
  if (/last\s+ball|previous\s+ball|latest\s+ball|pichli\s+ball/.test(q)) {
    const lb = lastBallLookup(ctx);
    if (!lb) return getUnavailableMsg(lang);
    return `Previous ball (#${lb.seq}, ${lb.overText} ov): ${lb.description}`;
  }

  // 8. Most wickets / best bowler — MUST return bowler stats, NEVER combined team wickets!
  if (/best\s+bowler|leading\s+bowler|most\s+wickets|sabse\s+zyada\s+wicket|sabse\s+jyada\s+wicket|bowling\s+figures|who\s+took\s+(the\s+)?most\s+wickets|kis\s+bowler\s+ne/.test(q)) {
    const bw = mostWickets('single', null, ctx);
    if (!bw) return getUnavailableMsg(lang);
    return lang === 'hinglish'
      ? `${ctx.name} mein ${bw.name} ne sabse zyada ${bw.wickets} wicket liye hain (${bw.runsConceded} runs, ${bw.overs} ov, economy ${bw.economy}).`
      : `${bw.name} has the most wickets in ${ctx.name}: ${bw.wickets}/${bw.runsConceded} in ${bw.overs} overs (economy ${bw.economy}).`;
  }

  // 9. Total wickets in match
  if (/wicket|gire/.test(q)) {
    return `${ctx.name}: ${ctx.totalWicketsInMatch} total wickets (${ctx.teamA.name} lost ${ctx.teamA.wickets}, ${ctx.teamB.name} lost ${ctx.teamB.wickets}).`;
  }

  // 10. Top scorer (supports optional team filter)
  if (/top\s+scorer|highest\s+(individual\s+)?(score|runs)|sabse\s+zyada\s+run|sabse\s+jyada\s+run|most\s+runs/.test(q)) {
    const teamFilter = mentionsA && !mentionsB ? ctx.teamA : mentionsB && !mentionsA ? ctx.teamB : null;
    const b = topScorer('single', teamFilter, null, ctx);
    if (!b || (b.runs === 0 && b.balls === 0)) return getUnavailableMsg(lang);
    return lang === 'hinglish'
      ? `${b.name} ${teamFilter ? `(${teamFilter.name}) ` : ''}top scorer hain: ${b.runs}${b.isOut ? '' : '*'} runs (${b.balls} balls, ${b.fours}x4, ${b.sixes}x6, SR ${b.strikeRate}) in ${ctx.name}.`
      : `${b.name}${teamFilter ? ` (${teamFilter.name})` : ''} top-scored with ${b.runs}${b.isOut ? '' : '*'} off ${b.balls} balls (${b.fours}x4, ${b.sixes}x6, SR ${b.strikeRate}) in ${ctx.name}.`;
  }

  // 11. Currently batting
  if (
    !/\b(average|avg|career|century|centuries|hundreds|fifties|ranking|stats?|statistics|history|historical|record|records)\b/.test(q) &&
    /\b(who(?:'s|\s+is|\s+are)?\s+(?:currently\s+)?batting|kaun\s+(?:batting|khel)(?:\s+kar)?\s+rah[aei]|abhi\s+batting|batting\s+kar\s+rah[aei]|currently\s+batting|current\s+batters?|on\s+strike|striker|non[-\s]?striker|crease|batting\s+pair|batting\s+team|which\s+team\s+is\s+batting|khel\s+rah[aei])\b/.test(q) &&
    ctx.status === 'live' &&
    ctx.currentPlayers?.striker
  ) {
    const cp = ctx.currentPlayers;
    return lang === 'hinglish'
      ? `${ctx.name} mein abhi ${cp.striker} (striker) aur ${cp.nonStriker || 'partner'} batting kar rahe hain; ${cp.bowler || 'bowler'} bowling kar raha hai.`
      : `In ${ctx.name}, ${cp.striker} (striker) and ${cp.nonStriker || 'partner'} are currently batting against ${cp.bowler || 'the bowler'}.`;
  }

  // 12. Top performers
  if (/\b(perform|performer|achha|accha|star)\b/.test(q)) {
    const b = topScorer('single', null, null, ctx);
    const bw = mostWickets('single', null, ctx);
    if (!b && !bw) return getUnavailableMsg(lang);
    const parts = [];
    if (b) parts.push(`${b.name} (${b.runs} off ${b.balls} balls)`);
    if (bw) parts.push(`${bw.name} (${bw.wickets}/${bw.runsConceded})`);
    return `Top performers in ${ctx.name}: ${parts.join(' and ')}.`;
  }

  // 13. Current score / match summary / schedule
  if (/score|status|summary|result|jeeta|win|batao|kab|start|schedule|time/.test(q)) {
    if (ctx.status === 'upcoming') {
      const when = ctx.scheduledAtIST || (ctx.scheduledAt ? new Date(ctx.scheduledAt).toLocaleString() : 'TBD');
      return lang === 'hinglish'
        ? `${ctx.name} abhi UPCOMING match hai. Scheduled start time: ${when}.`
        : lang === 'hindi'
        ? `${ctx.name} अभी आगामी (UPCOMING) मैच है। निर्धारित समय: ${when}।`
        : `${ctx.name} is an UPCOMING match scheduled to start at ${when}.`;
    }
    const cs = currentScore(ctx);
    const base = `${cs.name} (${cs.status.toUpperCase()}): ${cs.teamA.name} ${cs.teamA.score}/${cs.teamA.wickets} (${cs.teamA.overs} ov) vs ${cs.teamB.name} ${cs.teamB.score}/${cs.teamB.wickets} (${cs.teamB.overs} ov).`;
    return cs.resultText ? `${base} Result: ${cs.resultText}.` : base;
  }

  return getUnavailableMsg(lang);
}

/**
 * Light numeric grounding check against the supplied verified JSON context.
 */
function passesNumericGrounding(answer, verifiedData) {
  const dataStr = JSON.stringify(verifiedData);
  const allowedNums = new Set(dataStr.match(/\d+(?:\.\d+)?/g) || []);
  ['0', '1', '2', '3', '4', '5', '6', '10', '20'].forEach((n) => allowedNums.add(n));
  const ansNums = answer.match(/\d+(?:\.\d+)?/g) || [];
  for (const num of ansNums) {
    if (!allowedNums.has(num)) return false;
  }
  return true;
}

/**
 * Persist a conversation turn safely for authenticated users.
 */
async function saveTurn({ userId, conversationKey, role, text, intent, resolvedMatchIds, language }) {
  if (!userId) return;
  try {
    await AssistantMessage.create({
      userId,
      conversationKey: conversationKey || 'global',
      role,
      text: String(text || '').slice(0, 2000),
      intent: intent || 'general',
      resolvedMatchIds: Array.isArray(resolvedMatchIds) ? resolvedMatchIds : [],
      language: language || 'english',
    });
  } catch (err) {
    console.warn('[AskMatch] Failed to persist assistant turn:', err.message);
  }
}

async function getConversationHistory(userId, conversationKey = 'global', limit = 40) {
  if (!userId) return [];
  const rows = await AssistantMessage.find({ userId, conversationKey })
    .sort({ createdAt: -1 })
    .limit(limit)
    .lean();
  return rows.reverse().map((r) => ({
    id: String(r._id),
    role: r.role,
    text: r.text,
    intent: r.intent,
    resolvedMatchIds: r.resolvedMatchIds || [],
    language: r.language,
    createdAt: r.createdAt,
  }));
}

async function clearConversationHistory(userId, conversationKey = 'global') {
  if (!userId) return;
  await AssistantMessage.deleteMany({ userId, conversationKey });
}

/**
 * Main conversational Ask the Match handler.
 * Supports:
 *  - Greetings / normal conversation (no MongoDB match query!)
 *  - Historical questions across ALL stored matches
 *  - Multi-match resolution by team/match names
 *  - Live single-match questions
 *  - Follow-up context using persisted conversation history
 *  - English, Hindi, and Hinglish responses
 *  - Polite handling of abusive input
 *  - Strict data grounding & safe deterministic fallback
 */
async function askMatch(matchId, question, options = {}) {
  const { userId = null, conversationKey = null } = options;
  const cleanQ = typeof question === 'string' ? question.trim() : '';
  if (!cleanQ) {
    throw new HttpError(400, 'question is required');
  }
  if (cleanQ.length > 500) {
    throw new HttpError(400, 'question must be 500 characters or fewer');
  }

  const effectiveKey = conversationKey || matchId || 'global';
  const lang = detectLanguage(cleanQ);

  // 1. Polite refusal for abusive language (never repeats offensive words)
  if (localCheck(cleanQ).isAbusive) {
    const polite =
      lang === 'hindi'
        ? 'कृपया सम्मानजनक भाषा का प्रयोग करें। मैं क्रिकेट से जुड़े आपके सवालों में मदद करने के लिए यहाँ हूँ।'
        : lang === 'hinglish'
        ? 'Please respectful language use karein. Main cricket se jude sawalon mein madad karne ke liye hoon.'
        : "Please keep the conversation respectful. I'm happy to help with your cricket questions.";
    await saveTurn({ userId, conversationKey: effectiveKey, role: 'user', text: cleanQ, intent: 'moderated', language: lang });
    await saveTurn({ userId, conversationKey: effectiveKey, role: 'assistant', text: polite, intent: 'moderated', language: lang });
    return { answer: polite, intent: 'moderated', resolvedMatchIds: [], language: lang };
  }

  // 2. Greetings & normal conversation — DO NOT query MongoDB match data!
  const greetingType = detectGreetingType(cleanQ);
  if (greetingType) {
    let answer = getDeterministicGreeting(greetingType, lang);
    if (gemini.isConfigured() && gemini.isAvailable()) {
      try {
        const langInstr =
          lang === 'hindi'
            ? 'Reply naturally in Hindi (Devanagari script).'
            : lang === 'hinglish'
            ? 'Reply naturally in Hinglish (Hindi written in Roman script).'
            : 'Reply naturally in friendly concise English.';
        answer = await gemini.generateText(
          `You are Krikbuzz AI (NEVER say Cricbuzz), a friendly cricket assistant. Respond briefly (1-2 sentences) to the user's casual message. ${langInstr}\nUser: ${cleanQ}`,
          { timeoutMs: 5000, temperature: 0.4, maxRetries: 0 }
        );
      } catch {
        // Keep deterministic greeting
      }
    }
    await saveTurn({ userId, conversationKey: effectiveKey, role: 'user', text: cleanQ, intent: 'greeting', language: lang });
    await saveTurn({ userId, conversationKey: effectiveKey, role: 'assistant', text: answer, intent: 'greeting', language: lang });
    return { answer, intent: 'greeting', resolvedMatchIds: [], language: lang };
  }

  // 3. Load recent conversation history for follow-up context
  const recentHistory = userId ? await getConversationHistory(userId, effectiveKey, 10) : [];
  const lastAssistantWithMatch = [...recentHistory]
    .reverse()
    .find((m) => m.role === 'assistant' && m.resolvedMatchIds && m.resolvedMatchIds.length > 0);
  const prevMatchIds = lastAssistantWithMatch ? lastAssistantWithMatch.resolvedMatchIds : [];

  // 4. Load ALL stored matches from MongoDB for dynamic resolution & historical analytics
  const allMatches = await Match.find().sort({ updatedAt: -1 }).lean();

  let intent = 'single_match';
  let resolvedMatchIds = [];
  let verifiedPayload = null;
  let fallbackAnswer = getUnavailableMsg(lang);

  const isMultiExplicit = asksAboutMultipleMatches(cleanQ);
  const isOtherMatch = asksOtherMatch(cleanQ);
  const isUpcomingQ = asksUpcomingMatches(cleanQ);
  const isTodayQ = asksTodayMatches(cleanQ);
  const isCompletedQ = asksCompletedMatches(cleanQ);
  const isHistorical = asksHistoricalQuestion(cleanQ);
  const isGeneralCricket = asksGeneralCricketKnowledge(cleanQ);
  const queryMatches = resolveMatchesFromQuery(cleanQ, allMatches);
  const isFollowUpQ = asksFollowUp(cleanQ);

  // Reject clearly out-of-DB career/average/historical-year questions directly
  // so they never attach an unrelated live match or leak current batters on fallback.
  if (asksUnsupportedExternalStat(cleanQ, allMatches)) {
    const refusal = getUnavailableMsg(lang);
    await saveTurn({
      userId,
      conversationKey: effectiveKey,
      role: 'user',
      text: cleanQ,
      intent: 'unsupported_stat',
      resolvedMatchIds: [],
      language: lang,
    });
    await saveTurn({
      userId,
      conversationKey: effectiveKey,
      role: 'assistant',
      text: refusal,
      intent: 'unsupported_stat',
      resolvedMatchIds: [],
      language: lang,
    });
    return {
      answer: refusal,
      intent: 'unsupported_stat',
      resolvedMatchIds: [],
      language: lang,
    };
  }

  if (isGeneralCricket && queryMatches.length === 0) {
    let answer = getGeneralCricketFallback(cleanQ, lang);
    if (gemini.isConfigured() && gemini.isAvailable()) {
      try {
        const langInstr =
          lang === 'hindi'
            ? 'Reply concisely in Hindi (Devanagari script).'
            : lang === 'hinglish'
            ? 'Reply concisely in Hinglish (Hindi in Roman script).'
            : 'Reply concisely in clear English.';
        answer = await gemini.generateText(
          `You are Krikbuzz AI. Answer this general cricket rules/terminology question accurately in 1-3 sentences. Do NOT mention stored match data unless asked. ${langInstr}\nQuestion: ${cleanQ}`,
          { timeoutMs: 5000, temperature: 0.2, maxRetries: 0 }
        );
      } catch {
        // Keep accurate deterministic cricket explanation
      }
    }
    await saveTurn({ userId, conversationKey: effectiveKey, role: 'user', text: cleanQ, intent: 'general_cricket', language: lang });
    await saveTurn({ userId, conversationKey: effectiveKey, role: 'assistant', text: answer, intent: 'general_cricket', language: lang });
    return { answer, intent: 'general_cricket', resolvedMatchIds: [], language: lang };
  }

  if (isOtherMatch) {
    // Follow-up referring to "dusre/dusra live match" or "other/another match"
    const wantsLive = /\blive\b/i.test(cleanQ);
    const livePool = allMatches.filter((m) => m.status === 'live');
    const pool = wantsLive ? livePool : livePool.length > 0 ? livePool : allMatches;
    const others = pool.filter((m) => !prevMatchIds.includes(m._id));

    if (others.length === 1) {
      intent = 'followup';
      const ctx = await buildVerifiedContext(others[0]._id);
      resolvedMatchIds = [ctx.matchId];
      verifiedPayload = { scope: 'other_match', match: ctx, excludedPreviousMatchIds: prevMatchIds };
      fallbackAnswer = answerSingleMatchFallback(cleanQ, ctx, lang);
    } else if (others.length > 1) {
      intent = 'multi_match';
      const contexts = await Promise.all(others.map((m) => buildVerifiedContext(m._id)));
      resolvedMatchIds = contexts.map((c) => c.matchId);
      verifiedPayload = { scope: 'multi_match_others', matches: contexts, excludedPreviousMatchIds: prevMatchIds };
      fallbackAnswer =
        lang === 'hinglish'
          ? `Multiple other matches available hain — kaunsa chahiye?\n${contexts.map((c) => `- ${c.name} (${c.status.toUpperCase()}): ${c.teamA.name} ${c.teamA.score}/${c.teamA.wickets} vs ${c.teamB.name} ${c.teamB.score}/${c.teamB.wickets}`).join('\n')}`
          : `There are multiple other matches available — which one do you mean?\n${contexts.map((c) => `- ${c.name} (${c.status.toUpperCase()}): ${c.teamA.name} ${c.teamA.score}/${c.teamA.wickets} vs ${c.teamB.name} ${c.teamB.score}/${c.teamB.wickets}`).join('\n')}`;
    } else {
      intent = 'multi_match';
      verifiedPayload = { scope: 'no_other_live_match', liveMatches: livePool.map((m) => m.name) };
      fallbackAnswer =
        lang === 'hinglish'
          ? 'Abhi koi aur live match chal raha nahi hai.'
          : lang === 'hindi'
          ? 'अभी कोई दूसरा लाइव मैच नहीं चल रहा है।'
          : 'There is no other live match running right now.';
    }
  } else if (isUpcomingQ && queryMatches.length === 0) {
    intent = 'upcoming_matches';
    const hist = await buildHistoricalContext(allMatches);
    verifiedPayload = { scope: 'upcoming_matches', upcomingMatches: hist.upcomingMatches };
    if (hist.upcomingMatches.length === 0) {
      fallbackAnswer =
        lang === 'hinglish'
          ? 'Abhi koi upcoming match scheduled nahi hai.'
          : lang === 'hindi'
          ? 'अभी कोई आगामी मैच निर्धारित नहीं है।'
          : 'There are currently no upcoming matches scheduled in the database.';
    } else {
      fallbackAnswer = hist.upcomingMatches
        .map((m) => `${m.name} (UPCOMING) — Scheduled: ${m.scheduledAtIST || m.scheduledAt || 'TBD'}`)
        .join('\n');
    }
  } else if (isTodayQ && queryMatches.length === 0) {
    intent = 'today_matches';
    const hist = await buildHistoricalContext(allMatches);
    const todayIST = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
    const todaysMatches = allMatches.filter((m) => {
      if (!m.scheduledAt) return false;
      const d = new Date(m.scheduledAt).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
      return d === todayIST;
    });
    verifiedPayload = { scope: 'today_matches', todayIST, matches: todaysMatches.map((m) => ({ matchId: m._id, name: m.name, status: m.status, scheduledAt: m.scheduledAt })) };
    if (todaysMatches.length === 0) {
      const nextUp = hist.upcomingMatches[0];
      fallbackAnswer = nextUp
        ? `Aaj (${todayIST}) koi match scheduled nahi hai. Agla upcoming match: ${nextUp.name} — ${nextUp.scheduledAtIST}.`
        : `No matches are scheduled for today (${todayIST}).`;
    } else {
      fallbackAnswer = todaysMatches
        .map((m) => {
          const when = m.scheduledAt
            ? new Date(m.scheduledAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true }) + ' IST'
            : 'TBD';
          return `${m.name} (${m.status.toUpperCase()})${m.status === 'upcoming' ? ` — ${when}` : `: ${m.teamA.score}/${m.teamA.wickets} vs ${m.teamB.score}/${m.teamB.wickets}`}`;
        })
        .join('\n');
    }
  } else if ((isHistorical || isCompletedQ) && queryMatches.length === 0) {
    intent = 'historical';
    const hist = await buildHistoricalContext(allMatches);
    verifiedPayload = { scope: 'all_stored_matches', historical: hist };
    fallbackAnswer = answerHistoricalFallback(cleanQ, hist, lang);
  } else if (isMultiExplicit) {
    intent = 'multi_match';
    const liveMatches = allMatches.filter((m) => m.status === 'live');
    const wantsLiveOnly = /\blive\b|chal\s+rah|ongoing|running|लाइव|चल\s+रहा/i.test(cleanQ);
    let targetList;
    if (queryMatches.length >= 2) {
      // Deduplicate by team pair so empty duplicate demo doesn't show alongside the real played match
      const seenPairs = new Set();
      targetList = [];
      for (const qm of queryMatches) {
        const pairKey = [normalizeText(qm.match.teamA?.name), normalizeText(qm.match.teamB?.name)].sort().join('|');
        if (seenPairs.has(pairKey)) continue;
        seenPairs.add(pairKey);
        targetList.push(qm.match);
      }
    } else if (wantsLiveOnly) {
      // NEVER substitute completed matches when 0 matches are currently live!
      targetList = liveMatches;
    } else {
      targetList = liveMatches.length > 0 ? liveMatches : allMatches.slice(0, 3);
    }

    if (targetList.length === 0) {
      const hist = await buildHistoricalContext(allMatches);
      const nextUp = hist.upcomingMatches[0];
      intent = 'live_matches';
      verifiedPayload = { scope: 'no_live_matches', liveMatches: [], nextUpcomingMatch: nextUp || null };
      if (lang === 'hindi') {
        fallbackAnswer = nextUp
          ? `अभी कोई भी मैच लाइव नहीं है। अगला आगामी मैच: ${nextUp.name} (${nextUp.scheduledAtIST})।`
          : 'अभी कोई भी मैच लाइव नहीं है।';
      } else if (lang === 'hinglish') {
        fallbackAnswer = nextUp
          ? `Abhi koi bhi match live nahi hai. Agla upcoming match: ${nextUp.name} — ${nextUp.scheduledAtIST}.`
          : 'Abhi koi bhi match live nahi hai.';
      } else {
        fallbackAnswer = nextUp
          ? `No matches are currently live. Next upcoming match: ${nextUp.name} (${nextUp.scheduledAtIST}).`
          : 'No matches are currently live.';
      }
    } else {
      const contexts = await Promise.all(targetList.map((m) => buildVerifiedContext(m._id)));
      resolvedMatchIds = contexts.map((c) => c.matchId);
      verifiedPayload = { scope: 'multi_match', matches: contexts };
      fallbackAnswer = contexts
        .map(
          (c) =>
            `${c.name} (${c.status.toUpperCase()}): ${c.teamA.name} ${c.teamA.score}/${c.teamA.wickets} (${c.teamA.overs} ov) vs ${c.teamB.name} ${c.teamB.score}/${c.teamB.wickets} (${c.teamB.overs} ov)${c.resultText ? ` — ${c.resultText}` : ''}.`
        )
        .join('\n');
    }
  } else if (queryMatches.length >= 1) {
    // Explicit team/match mentioned (e.g., "India Australia ka score" or "Aur Australia ka run rate?")
    let topMatch = queryMatches[0];
    // If this is a follow-up and the previous turn's match is among matches, stick with that match!
    if (isFollowUpQ && prevMatchIds.length > 0) {
      const prevHit = queryMatches.find((x) => prevMatchIds.includes(x.match._id));
      if (prevHit) topMatch = prevHit;
    } else if (topMatch.score === 1 && queryMatches.length > 1 && /previous|last|pichl|completed/.test(cleanQ.toLowerCase())) {
      topMatch = queryMatches.find((x) => x.match.status === 'completed') || topMatch;
    }
    intent = isFollowUpQ ? 'followup' : 'single_match';
    const ctx = await buildVerifiedContext(topMatch.match._id);
    resolvedMatchIds = [ctx.matchId];
    verifiedPayload = { scope: intent === 'followup' ? 'followup_single_match' : 'single_match', match: ctx };
    fallbackAnswer = answerSingleMatchFallback(cleanQ, ctx, lang);
  } else if (
    // Did user ask about teams that do NOT exist in MongoDB (e.g. "India Pakistan" when no match exists)?
    /\b(vs|versus|against)\b/i.test(cleanQ)
  ) {
    intent = 'unsupported_stat';
    verifiedPayload = { scope: 'not_found', availableMatches: allMatches.map((m) => m.name) };
    fallbackAnswer = getUnavailableMsg(lang);
  } else if (isFollowUpQ && prevMatchIds.length > 0 && allMatches.some((m) => m._id === prevMatchIds[0])) {
    // Follow-up referring to previous turn's match!
    intent = 'followup';
    const ctx = await buildVerifiedContext(prevMatchIds[0]);
    resolvedMatchIds = [ctx.matchId];
    verifiedPayload = { scope: 'followup_single_match', match: ctx };
    fallbackAnswer = answerSingleMatchFallback(cleanQ, ctx, lang);
  } else if (matchId && matchId !== 'global' && allMatches.some((m) => m._id === matchId)) {
    // Default to the selected/active match context
    intent = 'single_match';
    const ctx = await buildVerifiedContext(matchId);
    resolvedMatchIds = [ctx.matchId];
    verifiedPayload = { scope: 'single_match', match: ctx };
    fallbackAnswer = answerSingleMatchFallback(cleanQ, ctx, lang);
  } else if (prevMatchIds.length > 0 && allMatches.some((m) => m._id === prevMatchIds[0])) {
    intent = 'followup';
    const ctx = await buildVerifiedContext(prevMatchIds[0]);
    resolvedMatchIds = [ctx.matchId];
    verifiedPayload = { scope: 'followup_single_match', match: ctx };
    fallbackAnswer = answerSingleMatchFallback(cleanQ, ctx, lang);
  } else {
    // Global cross-match context with no match specified
    const liveMatches = allMatches.filter((m) => m.status === 'live');
    if (liveMatches.length === 1) {
      intent = 'single_match';
      const ctx = await buildVerifiedContext(liveMatches[0]._id);
      resolvedMatchIds = [ctx.matchId];
      verifiedPayload = { scope: 'single_match', match: ctx };
      fallbackAnswer = answerSingleMatchFallback(cleanQ, ctx, lang);
    } else if (liveMatches.length > 1) {
      intent = 'clarification';
      verifiedPayload = {
        scope: 'multiple_live_need_clarification',
        liveMatches: liveMatches.map((m) => ({
          matchId: m._id,
          name: m.name,
          status: m.status,
          score: `${m.teamA.shortName} ${m.teamA.score}/${m.teamA.wickets} vs ${m.teamB.shortName} ${m.teamB.score}/${m.teamB.wickets}`,
        })),
      };
      fallbackAnswer =
        lang === 'hinglish'
          ? `Abhi ${liveMatches.length} matches live hain. Aap kis match ke baare mein pooch rahe hain?\n${liveMatches.map((m) => `- ${m.name}`).join('\n')}`
          : lang === 'hindi'
          ? `अभी ${liveMatches.length} मैच लाइव हैं। आप किस मैच के बारे में पूछना चाहते हैं?\n${liveMatches.map((m) => `- ${m.name}`).join('\n')}`
          : `There are ${liveMatches.length} live matches right now. Which match would you like to know about?\n${liveMatches.map((m) => `- ${m.name}`).join('\n')}`;
    } else {
      const hist = await buildHistoricalContext(allMatches);
      intent = 'historical';
      verifiedPayload = { scope: 'all_stored_matches', historical: hist };
      fallbackAnswer =
        allMatches.length > 0
          ? `Which match would you like to know about? Available matches: ${allMatches.map((m) => `${m.name} (${m.status})`).join(', ')}.`
          : getUnavailableMsg(lang);
    }
  }

  // 5. Generate natural, grounded response with Gemini (skipped cleanly if circuit open)
  let finalAnswer = fallbackAnswer;
  if (gemini.isConfigured() && gemini.isAvailable() && verifiedPayload) {
    try {
      const langInstruction =
        lang === 'hindi'
          ? 'Respond naturally in Hindi (Devanagari script).'
          : lang === 'hinglish'
          ? 'Respond naturally in Hinglish (Hindi written in Roman script, e.g., "India ka score 185/8 hai").'
          : 'Respond naturally in clear, concise English.';

      const historyText = recentHistory
        .slice(-6)
        .map((h) => `${h.role === 'user' ? 'User' : 'Assistant'}: ${h.text}`)
        .join('\n');

      const systemInstruction = [
        'You are Krikbuzz AI, a helpful, natural, conversational cricket assistant.',
        'STRICT GROUNDING RULES:',
        '1. For factual cricket stats, scores, wickets, overs, players, results, and records, use ONLY the Verified MongoDB Data JSON below.',
        '2. NEVER invent scores, wickets, overs, player names, stats, historical records, or match results.',
        `3. If the requested fact is NOT present in the JSON (e.g. a real-world player not in the DB, a historical event not in the DB, or a match that does not exist), respond clearly that it is unavailable using: "${getUnavailableMsg(lang)}"`,
        '4. Use the Conversation History to understand follow-up references like "aur Australia ka run rate?", "previous over", "that innings", etc.',
        '5. Keep answers concise (1-4 sentences), clear, and friendly.',
        `6. ${langInstruction}`,
      ].join('\n');

      const prompt = [
        `Intent: ${intent}`,
        historyText ? `Recent Conversation History:\n${historyText}` : '',
        `Verified MongoDB Data:\n${JSON.stringify(verifiedPayload)}`,
        `Current User Question: ${cleanQ}`,
      ]
        .filter(Boolean)
        .join('\n\n');

      const generated = await gemini.generateText(prompt, {
        timeoutMs: 9000,
        temperature: 0.1,
        systemInstruction,
      });

      if (passesNumericGrounding(generated, verifiedPayload)) {
        finalAnswer = generated;
      } else {
        console.warn('[AskMatch] Rejected ungrounded numeric claim from Gemini; using verified backend answer.');
      }
    } catch (err) {
      console.warn('[AskMatch] Gemini error, falling back to verified backend answer:', err.message);
    }
  }

  // 6. Save turns for persistent conversation history
  await saveTurn({
    userId,
    conversationKey: effectiveKey,
    role: 'user',
    text: cleanQ,
    intent,
    resolvedMatchIds,
    language: lang,
  });
  await saveTurn({
    userId,
    conversationKey: effectiveKey,
    role: 'assistant',
    text: finalAnswer,
    intent,
    resolvedMatchIds,
    language: lang,
  });

  return { answer: finalAnswer, intent, resolvedMatchIds, language: lang };
}

module.exports = {
  askMatch,
  buildVerifiedContext,
  buildHistoricalContext,
  getConversationHistory,
  clearConversationHistory,
  detectLanguage,
  detectGreetingType,
  resolveMatchesFromQuery,
  batterStats,
  bowlerStats,
  topScorer,
  mostWickets,
  overRuns,
  chaseStatus,
  currentScore,
  lastBallLookup,
  hasUnknownPlayerMention,
  UNAVAILABLE_MESSAGE: UNAVAILABLE_EN,
};
