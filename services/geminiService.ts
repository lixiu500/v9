
import { GoogleGenAI, Type, GenerateContentResponse } from "@google/genai";
import { MeetingAgenda } from '../types';

// User provided key for OpenRouter specific function
const OPENROUTER_API_KEY = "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";

// Helper: Safe API Key Extraction for any environment (Mobile/Web/Node)
const getApiKey = (): string | undefined => {
  try {
    // 1. Try standard process.env (Bundlers like Vite/Webpack replace this string literal)
    // @ts-ignore
    if (typeof process !== 'undefined' && process.env && process.env.API_KEY) {
      // @ts-ignore
      return process.env.API_KEY;
    }
    // 2. Fallback check (rare but safe)
    // @ts-ignore
    if (typeof window !== 'undefined' && window.GEMINI_API_KEY) {
      // @ts-ignore
      return window.GEMINI_API_KEY;
    }
  } catch (e) {
    console.warn("Environment check failed", e);
  }
  return undefined;
};

const getAiClient = () => {
  const apiKey = getApiKey();
  if (!apiKey) {
    console.error("System Config Error: API_KEY is missing from environment.");
    // We throw a specific error string that UI components can check for
    throw new Error("API_KEY_MISSING");
  }
  return new GoogleGenAI({ apiKey });
};

// Helper: Timeout Wrapper to prevent infinite loading on mobile networks
// Increased default timeout to 40s to reduce NETWORK_TIMEOUT errors on slower connections
const withTimeout = async <T>(promise: Promise<T>, ms: number = 40000): Promise<T> => {
  let timeoutId: any;
  const timeoutPromise = new Promise<T>((_, reject) => {
    timeoutId = setTimeout(() => {
      reject(new Error("NETWORK_TIMEOUT"));
    }, ms);
  });
  try {
    const result = await Promise.race([promise, timeoutPromise]);
    clearTimeout(timeoutId);
    return result;
  } catch (error) {
    clearTimeout(timeoutId);
    throw error;
  }
};

// Robust JSON extractor
const cleanJsonString = (str: string): string => {
  const start = str.indexOf('{');
  const end = str.lastIndexOf('}');
  if (start !== -1 && end !== -1) {
    return str.substring(start, end + 1);
  }
  return str.replace(/```json\n?|\n?```/g, '').trim();
};

export const generateMorningMeeting = async (yesterdayContext: string): Promise<MeetingAgenda> => {
  try {
    const prompt = `
      You are an expert Restaurant Manager conducting the "Ri Xin Zhi Hui" (Daily Innovation Meeting).
      Context from yesterday (User Input): "${yesterdayContext}".
      
      Structure the meeting agenda according to these strict rules:
      1. Data Prep: Summarize key complaints and ops data based strictly on the input.
      2. Problem Review: Focus on ONE key problem mentioned. Analyze the ROOT CAUSE (System/Process issue, not blaming individuals). If no problem is explicitly mentioned, find a potential process improvement.
      3. Improvement Item: Define ONE specific, actionable improvement for TODAY that solves the root cause.
      
      IMPORTANT: Output strictly valid JSON in Simplified Chinese using this schema:
      {
        "theme": "A short, motivating theme for today",
        "dataSummary": "Summary of yesterday's data/complaints",
        "problemAnalysis": "Root cause analysis",
        "improvementPlan": "Specific action item for today",
        "script": "Manager's speech script"
      }
      Do not include markdown formatting like \`\`\`json. Just the raw JSON object.
    `;

    // Using OpenRouter API with google/gemini-3-pro-preview as requested
    const response = await withTimeout(fetch("https://openrouter.ai/api/v1/chat/completions", {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${OPENROUTER_API_KEY}`,
        "Content-Type": "application/json",
        "HTTP-Referer": typeof window !== 'undefined' ? window.location.href : "https://opsflow.app",
        "X-Title": "OpsFlow"
      },
      body: JSON.stringify({
        "model": "google/gemini-3-pro-preview",
        "messages": [
          {
            "role": "user",
            "content": prompt
          }
        ],
        "reasoning": { "enabled": true }
      })
    }));

    if (!response.ok) {
       let errorDetails = "";
       try { errorDetails = await response.text(); } catch (e) {}
       throw new Error(`OpenRouter API Error: ${response.status} ${errorDetails}`);
    }

    const result = await response.json();
    const message = result.choices?.[0]?.message;

    if (message && message.content) {
      try {
        return JSON.parse(cleanJsonString(message.content)) as MeetingAgenda;
      } catch (e) {
        console.error("JSON Parse Error:", e, "Content:", message.content);
        throw new Error("Invalid JSON format from AI");
      }
    }
    throw new Error("Empty response from AI");
  } catch (error: any) {
    console.error("Failed to generate meeting:", error);
    throw error;
  }
};

export const getTaskAdvice = async (taskTitle: string, context: string): Promise<string> => {
  try {
    const ai = getAiClient();
    const response = await withTimeout(ai.models.generateContent({
      model: 'gemini-2.5-flash',
      contents: `You are a strict but helpful Restaurant Operations Director.
      The manager is currently performing this task: "${taskTitle}".
      Context/Description: "${context}".
      
      Give 3 bullet points of critical advice on what to look for, common mistakes to avoid, or how to execute this perfectly.
      Keep it actionable and concise.
      Output language: Simplified Chinese.`,
    }), 20000) as GenerateContentResponse; // Increased timeout to 20s
    return response.text || "暂时无法获取建议。";
  } catch (error) {
    console.error("Error fetching advice", error);
    return "请确保遵循所有安全规程。再次检查您的清单。";
  }
};

export const getSOPGuidance = async (taskName: string, subtaskLabel: string): Promise<string> => {
  try {
    const ai = getAiClient();
    const response = await withTimeout(ai.models.generateContent({
      model: 'gemini-2.5-flash',
      contents: `
        Role: Restaurant Operations Expert / Master Trainer.
        Context: The Manager is performing the task "${taskName}".
        Specific Sub-task/Action: "${subtaskLabel}".

        Provide a concise Standard Operating Procedure (SOP) guide for this specific action.
        Structure:
        1. **核心标准 (Key Standard)**: What does "perfect" look like?
        2. **关键动作 (Critical Steps)**: How to execute it correctly?
        3. **避坑指南 (What to Avoid)**: Common mistakes.

        Keep it professional, direct, and practical.
        Output language: Simplified Chinese.
      `,
    }), 20000) as GenerateContentResponse;
    return response.text || "暂时无法获取标准指导。";
  } catch (error) {
    console.error("Error fetching SOP guidance", error);
    return "无法连接至标准数据库 (网络超时)。";
  }
};

interface VerificationResult {
  pass: boolean;
  reason: string;
}

// Verifies if the uploaded image matches the SOP requirement
export const verifySopImage = async (
  imageBase64: string, 
  taskTitle: string, 
  subtaskLabel: string
): Promise<VerificationResult> => {
  try {
    const ai = getAiClient();
    
    // Safety check for image format
    if (!imageBase64 || !imageBase64.includes(',')) {
        return { pass: false, reason: "图片数据格式无效" };
    }

    // Extract base64 data
    const base64Data = imageBase64.split(',')[1];
    const mimeType = imageBase64.split(';')[0].split(':')[1] || 'image/jpeg';

    const response = await withTimeout(ai.models.generateContent({
      model: 'gemini-2.5-flash',
      contents: {
        parts: [
          {
            inlineData: {
              mimeType: mimeType,
              data: base64Data
            }
          },
          {
            text: `
              You are a strict Restaurant Quality Assurance Inspector.
              
              Task Context: ${taskTitle}
              Specific Requirement (SOP): "${subtaskLabel}"
              
              Analyze the attached image. Does this image demonstrate that the requirement has been correctly and fully completed?
              
              Rules:
              1. If image is blurry, black, or irrelevant -> FAIL.
              2. If task is "Clean table" and there is trash -> FAIL.
              3. If task is "Uniform check" and messy -> FAIL.
              4. If clearly good -> PASS.
              
              Output JSON:
              {
                "pass": boolean,
                "reason": "A short, direct explanation in Simplified Chinese (max 15 words)."
              }
            `
          }
        ]
      },
      config: {
        responseMimeType: "application/json",
        responseSchema: {
          type: Type.OBJECT,
          properties: {
             pass: { type: Type.BOOLEAN },
             reason: { type: Type.STRING }
          },
          required: ["pass", "reason"]
        }
      }
    }), 30000) as GenerateContentResponse; // 30s timeout for image analysis

    if (response.text) {
      const result = JSON.parse(cleanJsonString(response.text));
      return result as VerificationResult;
    }
    
    return { pass: false, reason: "AI 无法解析图像，请重试。" };

  } catch (error: any) {
    console.error("SOP Verification failed", error);

    // Specific error mapping for mobile users
    const msg = error.message || String(error);

    if (msg.includes("API_KEY_MISSING")) {
        return { pass: false, reason: "系统配置错误：缺少 API 密钥" };
    }
    if (msg.includes("NETWORK_TIMEOUT")) {
        return { pass: false, reason: "网络连接超时，请检查信号" };
    }
    if (msg.includes("API Key") || msg.includes("403")) {
        return { pass: false, reason: "API 密钥无效或无权限" };
    }
    if (msg.includes("400") || msg.includes("InvalidArgument")) {
        return { pass: false, reason: "图片格式不支持，请压缩后重试" };
    }
    if (msg.includes("Failed to fetch")) {
        return { pass: false, reason: "网络断开，请检查网络设置" };
    }
    
    return { pass: false, reason: "服务连接中断，请重试" };
  }
};

export const generateSopVideo = async (topic: string): Promise<string> => {
  // @ts-ignore
  if (typeof window !== 'undefined' && window.aistudio && window.aistudio.hasSelectedApiKey) {
     // @ts-ignore
     const hasKey = await window.aistudio.hasSelectedApiKey();
     // @ts-ignore
     if (!hasKey) await window.aistudio.openSelectKey();
  }

  const ai = getAiClient();
  const apiKey = getApiKey() || '';

  try {
    let operation: any = await withTimeout(ai.models.generateVideos({
      model: 'veo-3.1-fast-generate-preview',
      prompt: `Training video, restaurant setting: ${topic}. Realistic, 4k.`,
      config: { numberOfVideos: 1, resolution: '720p', aspectRatio: '16:9' }
    }), 15000); // Initial request timeout

    while (!operation.done) {
      await new Promise(resolve => setTimeout(resolve, 5000));
      operation = await ai.operations.getVideosOperation({ operation: operation });
    }

    const videoUri = operation.response?.generatedVideos?.[0]?.video?.uri;
    if (!videoUri) throw new Error("No video URI returned.");

    const response = await fetch(`${videoUri}&key=${apiKey}`);
    if (!response.ok) throw new Error("Video fetch failed");
    
    const blob = await response.blob();
    return URL.createObjectURL(blob);

  } catch (error) {
    console.error("Video generation failed:", error);
    throw error;
  }
};

export const evaluatePerformance = async (input: string): Promise<string> => {
  try {
    const ai = getAiClient();
    const response = await withTimeout(ai.models.generateContent({
      model: 'gemini-2.5-flash',
      contents: `Analyze report: "${input}". Rate tone/clarity. Suggest 1 improvement. Format: "**评分:** [Score]/10\n\n**反馈:** [Feedback]" in Simplified Chinese.`,
    }), 20000) as GenerateContentResponse;
    return response.text || "评估完成。";
  } catch (error) {
    return "AI 评估服务暂时不可用。";
  }
};
