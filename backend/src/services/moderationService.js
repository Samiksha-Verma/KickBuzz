const gemini = require('./geminiService');

/**
 * Local deterministic abusive-language screen used as an immediate
 * safety net and fallback when Gemini is unavailable.
 */
const ABUSIVE_PATTERNS = [
  /\b(fuck|fucking|fucked|fucker|shit|bitch|bastard|asshole|dickhead|motherfucker|cunt|slut|whore)\b/i,
  /\b(kill\s+yourself|go\s+die|kys|murder\s+you|i\s+will\s+kill|die\s+you)\b/i,
  /\b(idiot|moron|stupid\s+fool|dumbass|scumbag|loser\s+trash|worthless|piece\s+of\s+trash|piece\s+of\s+garbage|total\s+garbage|pathetic\s+loser|nobody\s+wants\s+you)\b/i,
  /\b(nigger|faggot|retard|spic|chink)\b/i,
  /\b(chutiya|madarchod|bhenchod|mc|bc|bsdk|gandu|harami|kamina|kutta|suar|randi)\b/i,
];

function localCheck(text) {
  for (const re of ABUSIVE_PATTERNS) {
    if (re.test(text)) {
      return { isAbusive: true, reason: 'Message contains abusive or offensive language', source: 'local' };
    }
  }
  return { isAbusive: false, reason: null, source: 'local' };
}

/**
 * Moderate chat message BEFORE persistence or broadcast.
 * Returns { isAbusive: boolean, reason: string|null, source: 'gemini'|'local' }.
 * Fail-safe: never silently approve clearly abusive text.
 */
async function moderateMessage(text) {
  const clean = String(text || '').trim();
  if (!clean) {
    return { isAbusive: true, reason: 'Empty message', source: 'local' };
  }

  // Always run fast deterministic filter first (zero latency, catches obvious abuse)
  const preCheck = localCheck(clean);
  if (preCheck.isAbusive) {
    return preCheck;
  }

  // If Gemini is configured, run AI moderation check
  if (gemini.isConfigured()) {
    try {
      const prompt = [
        'Classify whether the following live cricket fan chat message is abusive, hateful, harassing, threatening, or profane.',
        'Mild sports banter (like "great shot", "unlucky", "what a collapse", "come on India") is ALLOWED.',
        'Respond with STRICT JSON ONLY: {"abusive": true|false, "reason": "short reason or null"}',
        `Message: ${JSON.stringify(clean)}`,
      ].join('\n');

      const raw = await gemini.generateText(prompt, {
        timeoutMs: 5000,
        temperature: 0,
      });

      const jsonMatch = raw.match(/\{[\s\S]*\}/);
      if (jsonMatch) {
        const parsed = JSON.parse(jsonMatch[0]);
        if (typeof parsed.abusive === 'boolean') {
          return {
            isAbusive: parsed.abusive,
            reason: parsed.abusive
              ? String(parsed.reason || 'Message flagged as abusive by AI moderation')
              : null,
            source: 'gemini',
          };
        }
      }
      // Malformed model output -> fail closed only if suspicious, otherwise log and allow local verdict
      console.warn('[Moderation] Unparseable Gemini response:', raw);
    } catch (err) {
      console.warn('[Moderation] Gemini moderation unavailable, using local filter:', err.message);
    }
  }

  return preCheck;
}

module.exports = {
  moderateMessage,
  localCheck,
};
