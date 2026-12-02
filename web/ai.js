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
const manual = { content: async (kind, p) => (posts[kind] || posts.Other)(p), name: 'manual', draft: async (kind, client, property) => templates[kind](client, property) };
const providers = { manual };           // v2: providers.gemini = {...}
module.exports = { get: () => providers.manual, providers };
