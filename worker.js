const ALLOWED_ORIGIN = "https://asdaymakeer123-beep.github.io";

function json(data, status=200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Access-Control-Allow-Origin": ALLOWED_ORIGIN,
      "Access-Control-Allow-Headers": "Content-Type, Authorization",
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Vary": "Origin"
    }
  });
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get("Origin") || "";
    if (new URL(request.url).pathname === "/health" && request.method === "GET") {
      return new Response(JSON.stringify({
        ok: true,
        service: "SPELL AI Worker",
        status: "ready",
        configured: {
          openai: Boolean(env.OPENAI_API_KEY),
          firebase: Boolean(env.FIREBASE_WEB_API_KEY)
        }
      }), {status:200, headers:{
        "Content-Type":"application/json; charset=utf-8",
        "Access-Control-Allow-Origin": ALLOWED_ORIGIN,
        "Cache-Control":"no-store",
        "Vary":"Origin"
      }});
    }
    if (request.method === "OPTIONS") {
      if (origin !== ALLOWED_ORIGIN) return new Response(null, {status: 403});
      return new Response(null, {status: 204, headers: {
        "Access-Control-Allow-Origin": ALLOWED_ORIGIN,
        "Access-Control-Allow-Headers": "Content-Type, Authorization",
        "Access-Control-Allow-Methods": "POST, OPTIONS",
        "Vary": "Origin"
      }});
    }
    // Browser requests must come from the official SPELL AI site.
    // Requests without an Origin header (Cloudflare's test panel / server tools)
    // are allowed to continue to method and Firebase-token validation.
    if (origin && origin !== ALLOWED_ORIGIN) return json({error:"अनुमति नहीं है।"},403);
    if (request.method !== "POST") return json({error:"केवल POST अनुरोध मान्य है।"},405);
    if (!env.OPENAI_API_KEY || !env.FIREBASE_WEB_API_KEY) return json({error:"सर्वर secrets सेट नहीं हैं।"},503);

    const authHeader = request.headers.get("Authorization") || "";
    const idToken = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : "";
    if (!idToken) return json({error:"लॉगिन सत्यापन नहीं मिला।"},401);

    // Verify the Firebase ID token with Firebase Authentication before using the AI service.
    let identity;
    try {
      const verify = await fetch("https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=" + encodeURIComponent(env.FIREBASE_WEB_API_KEY), {
        method:"POST",
        headers:{"Content-Type":"application/json"},
        body:JSON.stringify({idToken})
      });
      identity = await verify.json();
      if (!verify.ok || !identity.users || !identity.users.length) return json({error:"लॉगिन की पुष्टि नहीं हुई। दोबारा लॉगिन करें।"},401);
    } catch {
      return json({error:"लॉगिन सत्यापन सेवा उपलब्ध नहीं है।"},502);
    }

    let body;
    try { body = await request.json(); } catch { return json({error:"अनुरोध पढ़ा नहीं जा सका।"},400); }
    const question = String(body.question || "").trim().slice(0,4000);
    if (!question) return json({error:"अपना सवाल लिखें।"},400);
    const history = Array.isArray(body.history) ? body.history.slice(-10).map(x => ({
      role: x.role === "assistant" ? "assistant" : "user",
      content: String(x.content || "").slice(0,2000)
    })) : [];
    const appData = body.appData && typeof body.appData === "object" ? body.appData : {};
    const safeContext = JSON.stringify({
      loans: Array.isArray(appData.loans) ? appData.loans.slice(0,40) : [],
      entries: Array.isArray(appData.entries) ? appData.entries.slice(-30) : [],
      reminders: Array.isArray(appData.reminders) ? appData.reminders.slice(0,40) : [],
      customers: Array.isArray(appData.customers) ? appData.customers.slice(-20) : [],
      bills: Array.isArray(appData.bills) ? appData.bills.slice(-20) : []
    }).slice(0,12000);

    const input = [
      ...history,
      {role:"user", content:"मेरे SPELL AI ऐप का उपलब्ध डेटा (JSON): " + safeContext + "\\n\\nमेरा सवाल: " + question}
    ];
    try {
      const ai = await fetch("https://api.openai.com/v1/responses", {
        method:"POST",
        headers:{"Authorization":"Bearer " + env.OPENAI_API_KEY, "Content-Type":"application/json"},
        body:JSON.stringify({
          model:"gpt-6.3-astra",
          instructions:"आप SPELL AI हैं, एक विनम्र हिंदी व्यक्तिगत और छोटे व्यवसाय सहायक। सरल, स्पष्ट हिंदी में जवाब दें। दिए गए ऐप डेटा को ही सही मानें; कोई रकम, EMI, तारीख या रिकॉर्ड न गढ़ें। यदि डेटा में उत्तर नहीं है तो साफ बताएं। वित्तीय निर्णयों पर जोखिम समझाएं, खुद को वित्तीय सलाहकार न बताएं। यूज़र के डेटा को केवल सवाल का उत्तर देने के लिए उपयोग करें।",
          input,
          store:false,
          max_output_tokens:700
        })
      });
      const result = await ai.json();
      if (!ai.ok) return json({error:result.error?.message || "AI सेवा ने अनुरोध स्वीकार नहीं किया।"},502);
      const answer = (result.output || []).flatMap(item => item.content || [])
        .filter(part => part.type === "output_text")
        .map(part => part.text).join("\\n").trim();
      if (!answer) return json({error:"AI से खाली जवाब मिला।"},502);
      return json({answer});
    } catch {
      return json({error:"AI सेवा से संपर्क नहीं हो पाया।"},502);
    }
  }
};
