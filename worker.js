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


let firebaseJwksCache = null;
let firebaseJwksExpiry = 0;
const firebaseCryptoKeyCache = new Map();

function decodeBase64Url(value) {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized + "=".repeat((4 - normalized.length % 4) % 4);
  return Uint8Array.from(atob(padded), ch => ch.charCodeAt(0));
}

async function verifyFirebaseIdToken(token) {
  const parts = token.split(".");
  if (parts.length !== 3) return false;

  let header, claims;
  try {
    header = JSON.parse(new TextDecoder().decode(decodeBase64Url(parts[0])));
    claims = JSON.parse(new TextDecoder().decode(decodeBase64Url(parts[1])));
  } catch {
    return false;
  }

  const now = Math.floor(Date.now() / 1000);
  if (header.alg !== "RS256" || !header.kid ||
      claims.aud !== "spell-ai-2d596" ||
      claims.iss !== "https://securetoken.google.com/spell-ai-2d596" ||
      typeof claims.sub !== "string" || !claims.sub ||
      !Number.isFinite(claims.exp) || claims.exp <= now ||
      !Number.isFinite(claims.iat) || claims.iat > now + 300) {
    return false;
  }

  try {
    if (!firebaseJwksCache || Date.now() >= firebaseJwksExpiry) {
      const response = await fetch("https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com");
      if (!response.ok) return false;
      const body = await response.json();
      if (!Array.isArray(body.keys)) return false;
      firebaseJwksCache = body.keys;
      const cacheControl = response.headers.get("Cache-Control") || "";
      const match = cacheControl.match(/max-age=(\d+)/i);
      firebaseJwksExpiry = Date.now() + Math.min(match ? Number(match[1]) : 3600, 86400) * 1000;
    }

    const jwk = firebaseJwksCache.find(key => key.kid === header.kid);
    if (!jwk) return false;
    let publicKey = firebaseCryptoKeyCache.get(header.kid);
    if (!publicKey) {
      publicKey = await crypto.subtle.importKey(
        "jwk", jwk, {name:"RSASSA-PKCS1-v1_5", hash:"SHA-256"}, false, ["verify"]
      );
      firebaseCryptoKeyCache.set(header.kid, publicKey);
      if (firebaseCryptoKeyCache.size > 8) {
        const oldestKid = firebaseCryptoKeyCache.keys().next().value;
        firebaseCryptoKeyCache.delete(oldestKid);
      }
    }
    const data = new TextEncoder().encode(parts[0] + "." + parts[1]);
    const signatureValid = await crypto.subtle.verify(
      "RSASSA-PKCS1-v1_5", publicKey, decodeBase64Url(parts[2]), data
    );
    return signatureValid ? claims : false;
  } catch {
    return false;
  }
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
          gemini: Boolean(env.GEMINI_API_KEY),
          firebase: true,
          voice: Boolean(env.VOICE_SERVICE_URL && env.VOICE_SERVICE_TOKEN),
          elevenlabsVoiceReady: Boolean(env.ELEVENLABS_API_KEY && env.ELEVENLABS_USER_APPROVED === "true")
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
    const authHeader = request.headers.get("Authorization") || "";
    const idToken = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : "";
    if (!idToken) return json({error:"लॉगिन सत्यापन नहीं मिला।"},401);

    // Verify Firebase ID tokens locally using Google's published signing keys.
    // This removes the need for a Firebase Web API key secret in Cloudflare.
    const claims = await verifyFirebaseIdToken(idToken);
    if (!claims) return json({error:"लॉगिन टोकन अमान्य या समाप्त है। SPELL AI से लॉगआउट करके दोबारा OTP लॉगिन करें।"},401);

    const route = new URL(request.url).pathname;
    // Voice biometric requests are authenticated by Firebase and proxied server-to-server.
    if (route === "/voice/enroll" || route === "/voice/verify") {
      if (!env.VOICE_SERVICE_URL || !env.VOICE_SERVICE_TOKEN) {
        return json({error:"Voice service अभी configure नहीं है।"},503);
      }
      let voiceBody;
      try { voiceBody = await request.json(); }
      catch { return json({error:"आवाज़ अनुरोध पढ़ा नहीं जा सका।"},400); }
      const audio = typeof voiceBody.audio_base64 === "string" ? voiceBody.audio_base64 : "";
      if (audio.length < 100 || audio.length > 12_000_000) {
        return json({error:"रिकॉर्डिंग का आकार सही नहीं है। 3–20 सेकंड की WAV रिकॉर्डिंग दें।"},400);
      }
      try {
        const serviceUrl = env.VOICE_SERVICE_URL.replace(/\/$/, "") + (route.endsWith("/enroll") ? "/enroll" : "/verify");
        const upstream = await fetch(serviceUrl, {
          method:"POST",
          headers:{"Content-Type":"application/json","X-Service-Token":env.VOICE_SERVICE_TOKEN},
          body:JSON.stringify({uid:claims.sub,audio_base64:audio})
        });
        const result = await upstream.json();
        return json(result,upstream.status);
      } catch {
        return json({error:"Voice service से संपर्क नहीं हो पाया।"},502);
      }
    }
    if (route === "/tts") {
      // Paid-provider safety gate: remain OFF unless the owner explicitly enables it.
      // Never consume ElevenLabs credits or trigger possible charges by default.
      if (env.ELEVENLABS_USER_APPROVED !== "true") {
        return json({error:"ElevenLabs आवाज़ अभी बंद है। इसे चालू करने से पहले आपकी स्पष्ट अनुमति जरूरी है।"},403);
      }
      if (!env.ELEVENLABS_API_KEY) return json({error:"ELEVENLABS_API_KEY सर्वर secret सेट नहीं है।"},503);
      let ttsBody;
      try { ttsBody = await request.json(); }
      catch { return json({error:"आवाज़ अनुरोध पढ़ा नहीं जा सका।"},400); }
      const speechText = String(ttsBody.text || "").trim().slice(0,2500);
      if (!speechText) return json({error:"बोलने के लिए टेक्स्ट नहीं मिला।"},400);
      try {
        const upstream = await fetch("https://api.elevenlabs.io/v1/text-to-speech/1qEiC6qsybMkmnNdVMbK?output_format=mp3_44100_128", {
          method:"POST",
          headers:{"xi-api-key":env.ELEVENLABS_API_KEY,"Content-Type":"application/json","Accept":"audio/mpeg"},
          body:JSON.stringify({text:speechText,model_id:"eleven_flash_v2_5",voice_settings:{stability:0.55,similarity_boost:0.78,style:0.15,use_speaker_boost:true}})
        });
        if (!upstream.ok) {
          let detail="ElevenLabs आवाज़ सेवा ने अनुरोध स्वीकार नहीं किया।";
          try { const err=await upstream.json(); detail=err.detail?.message || err.detail || err.message || detail; } catch {}
          return json({error:String(detail).slice(0,500)},upstream.status===429?429:502);
        }
        return new Response(upstream.body,{status:200,headers:{
          "Content-Type":"audio/mpeg",
          "Cache-Control":"no-store",
          "Access-Control-Allow-Origin":ALLOWED_ORIGIN,
          "Vary":"Origin"
        }});
      } catch {
        return json({error:"ElevenLabs आवाज़ सेवा से संपर्क नहीं हो पाया।"},502);
      }
    }
    if (route === "/video/analyze") {
      if (!env.OPENAI_API_KEY) return json({error:"OPENAI_API_KEY सर्वर secret सेट नहीं है।"},503);
      let upload;
      try { upload = await request.formData(); }
      catch { return json({error:"वीडियो अपलोड पढ़ा नहीं जा सका।"},400); }
      const video = upload.get("video");
      const goal = String(upload.get("goal") || "वीडियो में सबसे उपयोगी और रोचक हिस्से चुनें।").slice(0,1000);
      if (!video || typeof video.arrayBuffer !== "function" || !video.size) {
        return json({error:"वीडियो फ़ाइल नहीं मिली।"},400);
      }
      if (video.size > 60 * 1024 * 1024) {
        return json({error:"AI विश्लेषण के लिए वीडियो 60 MB से छोटा रखें।"},413);
      }
      if (video.type !== "video/mp4" && !/\.mp4$/i.test(video.name || "")) {
        return json({error:"पहले MP4 वीडियो चुनें।"},415);
      }

      let fileId = "";
      try {
        const fileForm = new FormData();
        fileForm.append("purpose","user_data");
        fileForm.append("file",video,video.name || "spell-ai-video.mp4");
        const uploaded = await fetch("https://api.openai.com/v1/files", {
          method:"POST",
          headers:{"Authorization":"Bearer " + env.OPENAI_API_KEY},
          body:fileForm
        });
        const uploadedData = await uploaded.json();
        if (!uploaded.ok || !uploadedData.id) {
          return json({error:uploadedData.error?.message || "वीडियो OpenAI पर अपलोड नहीं हो पाया।"},502);
        }
        fileId = uploadedData.id;

        const analysis = await fetch("https://api.openai.com/v1/responses", {
          method:"POST",
          headers:{"Authorization":"Bearer " + env.OPENAI_API_KEY,"Content-Type":"application/json"},
          body:JSON.stringify({
            model:"gpt-6.3-astra",
            reasoning:{effort:"low"},
            tools:[{type:"video_read",execution:"server"}],
            instructions:"आप एक पेशेवर वीडियो एडिटर हैं। वीडियो के दृश्य और ऑडियो दोनों समझें। केवल वास्तविक उपयोगी, स्पष्ट, अर्थपूर्ण और रोचक हिस्से सुझाएं। बेकार शुरुआत/अंत, लंबे खाली हिस्से, दोहराव और खराब/अस्पष्ट हिस्सों को छोड़ें। क्लिप समय सेकंड में दें, क्रम समयानुसार रखें, क्लिप एक-दूसरे से overlap न करें। अनुमानित समय न गढ़ें; वीडियो में दिखे समय का ही उपयोग करें। जवाब केवल JSON हो: {\"segments\":[{\"start\":0.0,\"end\":5.0,\"reason\":\"छोटा हिंदी कारण\"}]}. कम-से-कम 1 और अधिकतम 12 क्लिप दें। हर क्लिप कम-से-कम 2 सेकंड की हो।",
            input:[{role:"user",content:[
              {type:"input_video_reference",execution:"server",file_id:fileId},
              {type:"input_text",text:"मेरे लिए इस वीडियो का अच्छा highlight edit सुझाएं। मेरा निर्देश: " + goal + " केवल उपयोगी हिस्सों की शुरुआत और अंत के सेकंड JSON में दें।"}
            ]}],
            text:{format:{type:"json_object"}},
            store:false,
            max_output_tokens:1400
          })
        });
        const result = await analysis.json();
        if (!analysis.ok) {
          return json({error:result.error?.message || "AI वीडियो विश्लेषण विफल हुआ।"},502);
        }
        const outputText = (result.output || []).flatMap(item => item.content || [])
          .filter(part => part.type === "output_text")
          .map(part => part.text).join("\n").trim();
        if (!outputText) return json({error:"AI ने क्लिप सुझाव नहीं लौटाए।"},502);
        let parsed;
        try { parsed = JSON.parse(outputText); }
        catch { return json({error:"AI का क्लिप परिणाम पढ़ा नहीं जा सका।"},502); }
        const proposed = Array.isArray(parsed.segments) ? parsed.segments.map(item => ({
          start:Number(item.start),
          end:Number(item.end),
          reason:String(item.reason || "").slice(0,180)
        })).filter(item =>
          Number.isFinite(item.start) && Number.isFinite(item.end) &&
          item.start >= 0 && item.end > item.start &&
          item.end-item.start >= 2 && item.end-item.start <= 180
        ).sort((a,b)=>a.start-b.start) : [];
        // Reject overlapping or excessive suggestions before returning them to the editor.
        const segments = [];
        for (const item of proposed) {
          if (segments.length >= 12) break;
          const previous = segments[segments.length-1];
          if (previous && item.start < previous.end) continue;
          segments.push(item);
        }
        if (!segments.length) return json({error:"वीडियो में उपयोगी कट नहीं मिले।"},422);
        return json({segments});
      } catch {
        return json({error:"AI वीडियो विश्लेषण सेवा से संपर्क नहीं हो पाया।"},502);
      } finally {
        if (fileId) {
          try {
            await fetch("https://api.openai.com/v1/files/" + encodeURIComponent(fileId), {
              method:"DELETE",
              headers:{"Authorization":"Bearer " + env.OPENAI_API_KEY}
            });
          } catch {}
        }
      }
    }

    if (route !== "/chat") {
      return json({error:"यह SPELL AI API route उपलब्ध नहीं है।"},404);
    }
    if (!env.GEMINI_API_KEY) return json({error:"GEMINI_API_KEY सर्वर secret सेट नहीं है।"},503);

    let body;
    try { body = await request.json(); } catch { return json({error:"अनुरोध पढ़ा नहीं जा सका।"},400); }
    const question = String(body.question || "").trim().slice(0,4000);
    if (!question) return json({error:"अपना सवाल लिखें।"},400);
    const history = Array.isArray(body.history) ? body.history.slice(-2).map(x => ({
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
      {role:"user", content:"मेरे SPELL AI ऐप का उपलब्ध डेटा (JSON): " + safeContext + "\n\nमेरा सवाल: " + question}
    ];
    const contents = input.map(item => ({
      role: item.role === "assistant" ? "model" : "user",
      parts: [{text: item.content}]
    }));
    try {
      const ai = await fetch("https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-flash-lite:generateContent", {
        method:"POST",
        headers:{"x-goog-api-key":env.GEMINI_API_KEY, "Content-Type":"application/json"},
        body:JSON.stringify({
          systemInstruction:{parts:[{text:`आप SPELL AI हैं, एक विनम्र bilingual (Hindi + English) व्यक्तिगत और छोटे व्यवसाय सहायक। यूज़र जिस भाषा में सवाल पूछे, उसी भाषा में स्वाभाविक और स्पष्ट उत्तर दें: हिंदी/हिंग्लिश सवाल पर हिंदी/हिंग्लिश, English सवाल पर English। अगर सवाल दोनों भाषाओं में हो तो उसी मिश्रित शैली में उत्तर दें। दिए गए ऐप डेटा को ही सही मानें; कोई रकम, EMI, तारीख या रिकॉर्ड न गढ़ें। यदि डेटा में उत्तर नहीं है तो साफ बताएं। वित्तीय निर्णयों पर जोखिम समझाएं, खुद को वित्तीय सलाहकार न बताएं। यूज़र के डेटा को केवल सवाल का उत्तर देने के लिए उपयोग करें। आपका उत्तर हमेशा केवल वैध JSON object हो: {"answer":"यूज़र की भाषा में दिखाने वाला जवाब","action":null}। केवल तब action दें जब यूज़र साफ तौर पर ऐप में रिकॉर्ड दर्ज/सेव करने को कहे और जरूरी जानकारी मौजूद हो। अभी केवल कमाई/खर्च रिकॉर्ड समर्थित हैं। action का रूप {"type":"income" या "expense","amount":सकारात्मक संख्या,"note":"छोटा विवरण"} हो। कमाई के लिए type income, खर्च के लिए expense। रकम या विवरण अस्पष्ट/नदारद हो तो action null रखें और सवाल पूछें। किसी सवाल, उदाहरण, गणना या सलाह को रिकॉर्ड करने का आदेश न समझें। कभी भी बिना पुष्टि के सेव होने का दावा न करें।`}]},
          contents,
          generationConfig:{maxOutputTokens:350, temperature:0.2, responseMimeType:"application/json", thinkingConfig:{thinkingLevel:"MINIMAL"}}
        })
      });
      const result = await ai.json();
      if (!ai.ok) return json({error:result.error?.message || "Gemini AI सेवा ने अनुरोध स्वीकार नहीं किया।"},502);
      const outputText = (result.candidates?.[0]?.content?.parts || [])
        .map(part => part.text || "").join("\n").trim();
      if (!outputText) return json({error:result.promptFeedback?.blockReason || "Gemini से खाली जवाब मिला।"},502);
      let parsed;
      try { parsed = JSON.parse(outputText); }
      catch { return json({error:"Gemini का जवाब पढ़ा नहीं जा सका। कृपया दोबारा पूछें।"},502); }
      const answer = String(parsed.answer || "").slice(0,5000);
      let action = null;
      if (parsed.action && typeof parsed.action === "object") {
        const type = parsed.action.type;
        const amount = Number(parsed.action.amount);
        const note = String(parsed.action.note || "").trim().slice(0,160);
        if ((type === "income" || type === "expense") && Number.isFinite(amount) && amount > 0 && amount <= 100000000 && note) {
          action = {type, amount, note};
        }
      }
      if (!answer) return json({error:"Gemini से खाली जवाब मिला।"},502);
      return json({answer, action});
    } catch {
      return json({error:"Gemini AI सेवा से संपर्क नहीं हो पाया।"},502);
    }
  }
};
