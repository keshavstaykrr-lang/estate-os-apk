// AI provider plug-in point. v1 = manual templates only (no network, no key).
// v2: add a provider (e.g. Gemini) with the same interface and select it here.
const templates = {
  whatsapp: (c, p) => `Hello ${c.name}, this is regarding ${p ? p.title + ' in ' + p.location : 'a property that matches your requirement'}${p ? ` (${p.bhk}, Rs ${Number(p.price).toLocaleString('en-IN')})` : ''}. Would you like to schedule a site visit? Reply YES and I'll share details.`,
  email: (c, p) => `Subject: ${p ? p.bhk + ' option in ' + p.location : 'Property options for you'}\n\nDear ${c.name},\n\n${p ? `I'd like to share ${p.title} in ${p.location} (${p.bhk}, ${p.area_sqft || '-'} sq ft, Rs ${Number(p.price).toLocaleString('en-IN')}).` : 'I have a few properties that fit your budget and location.'}\nPlease let me know a convenient time for a call or visit.\n\nRegards`,
};
const price = p => { const n = Number(p.price) || 0; const v = n >= 1e7 ? (n / 1e7).toFixed(2).replace(/\.?0+$/, '') + ' Cr' : n >= 1e5 ? (n / 1e5).toFixed(1).replace(/\.0$/, '') + ' L' : n.toLocaleString('en-IN'); return 'Rs ' + v + (p.purpose === 'Rent' ? '/month' : ''); };
const ht = x => '#' + String(x || '').replace(/[^a-z0-9]/gi, '');
const facts = p => `${p.bhk}${p.area_sqft ? ' | ' + p.area_sqft + ' sq ft' : ''} | ${price(p)}`;
const place = p => [p.location, p.city].filter(Boolean).join(', ');
const posts = {
  Instagram: p => `✨ ${p.title}\n📍 ${place(p)}\n🛏 ${facts(p)}\n${p.amenities ? '✔ ' + p.amenities + '\n' : ''}\nDM or call to book your site visit today!\n\n#RealEstate ${ht(p.bhk)} ${ht(p.city)} ${ht(p.location)} ${p.purpose === 'Rent' ? '#ForRent' : '#ForSale'}`,
  Facebook: p => `New listing: ${p.title}\nLocation: ${place(p)}\n${facts(p)}\n${p.description ? '\n' + p.description + '\n' : ''}\nMessage me to arrange a visit.`,
  WhatsApp: p => `*${p.title}*\n📍 ${place(p)}\n${facts(p)}\nInterested? Reply YES for photos and a site visit.`,
  Email: p => `Subject: ${p.bhk} ${p.purpose === 'Rent' ? 'for rent' : 'for sale'} in ${p.location || p.city || 'your area'}\n\nHello,\n\nI'd like to share ${p.title} (${place(p)}).\n${facts(p)}\n\nReply to book a visit.\n\nRegards`,
};
posts.Other = posts.Facebook;
const manual = { ask: async () => { throw new Error('AI is not configured'); }, content: async (kind, p) => (posts[kind] || posts.Other)(p), name: 'manual', draft: async (kind, client, property) => templates[kind](client, property) };

// Optional Gemini provider. Runs wherever server.js runs (Node server, or inside the standalone app). The user's own key is used; it is never returned to the UI.
function gemini(s, ctx) {
  const lang = s.tone === 'Hinglish' ? 'Write in Hinglish (Hindi in Roman script mixed with simple English).' : s.tone === 'Friendly' ? 'Tone: warm and friendly.' : 'Tone: professional and polite.';
  const sys = `You help an Indian real-estate agent. Currency is Indian rupees. ${lang} Use ONLY the facts given; never invent prices, availability or client replies. Never claim a message was sent.` + (ctx.memory && ctx.memory.length ? `\nAgent's own notes:\n- ${ctx.memory.join('\n- ')}` : '');
  async function ask(prompt, o = {}) {
    const ac = new AbortController(), t = setTimeout(() => ac.abort(), 30000);
    try {
      const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(s.model)}:generateContent?key=${encodeURIComponent(s.api_key)}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: ac.signal, body: JSON.stringify({ systemInstruction: { parts: [{ text: sys }] }, contents: [{ role: 'user', parts: [{ text: prompt }] }], generationConfig: o.json ? { responseMimeType: 'application/json' } : {} }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error((j.error && j.error.message) || 'Gemini error ' + r.status);
      const text = ((j.candidates && j.candidates[0] && j.candidates[0].content && j.candidates[0].content.parts) || []).map(p => p.text || '').join('').trim();
      if (!text) throw new Error('Gemini returned an empty answer');
      return text;
    } catch (e) { throw new Error(e.name === 'AbortError' ? 'Gemini took too long (30s)' : e.message); } finally { clearTimeout(t); }
  }
  const pj = p => p ? JSON.stringify({ title: p.title, bhk: p.bhk, purpose: p.purpose, price: p.price, location: p.location, area_sqft: p.area_sqft, amenities: p.amenities }) : '';
  return {
    name: 'gemini', ask,
    draft: (kind, c, p) => ask(`Write a ${kind === 'email' ? 'short email (start with a "Subject:" line)' : 'WhatsApp message under 60 words'} from the agent to the client, inviting them to a site visit. Client: ${JSON.stringify({ name: c.name, wants: c.pref_bhk, location: c.pref_location, budget: c.budget_max })}. ${p ? 'Property: ' + pj(p) : ''} Output only the message.`),
    content: (kind, p) => ask(`Write a ${kind} post promoting this listing for an Indian audience. ${kind === 'Instagram' ? 'Include emojis and 6 relevant hashtags.' : 'Keep it concise.'} Listing: ${pj(p)} Output only the post.`),
  };
}
const providers = { manual, gemini };
module.exports = { get: (settings, ctx) => (settings && settings.enabled && settings.api_key ? gemini(settings, ctx || {}) : manual), providers };
