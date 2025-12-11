
import React, { useState, useEffect, useRef } from 'react';
import { Sparkles, Send, X, Bot, User, Trash2, Wrench } from 'lucide-react';
import { GoogleGenAI, Type, FunctionDeclaration, Tool, GenerateContentRequest, Part, Content } from "@google/genai";
import { ChatMessage, Task, SubTask } from '../types';

interface AIAssistantProps {
  activeTask: Task;
  onUpdateSubtask: (subtaskId: string, updates: Partial<SubTask>) => void;
}

const STORAGE_KEY = 'opsflow_ai_chat_history';

const AIAssistant: React.FC<AIAssistantProps> = ({ activeTask, onUpdateSubtask }) => {
  const [isOpen, setIsOpen] = useState(false);
  
  // Load initial state from local storage
  const [messages, setMessages] = useState<ChatMessage[]>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved) {
        return JSON.parse(saved);
      }
    } catch (e) {
      console.error("Failed to load chat history", e);
    }
    return [
      {
        role: 'model',
        text: `你好！我是运营助手。当前正在进行：“${activeTask.title}”。我可以协助你检查标准或记录问题，甚至可以直接帮你勾选清单哦！`,
        timestamp: Date.now()
      }
    ];
  });

  const [inputValue, setInputValue] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [processingTool, setProcessingTool] = useState(false);
  const messagesEndRef = useRef<HTMLDivElement>(null);

  // Sync messages to local storage
  useEffect(() => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(messages));
  }, [messages]);

  // Update initial greeting if task changes and chat is empty-ish
  useEffect(() => {
    if (messages.length <= 1) {
       // Optional: Soft reset greeting if context changes dramatically
       // But for continuity, we keep history.
    }
  }, [activeTask.id]);

  const scrollToBottom = () => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  };

  useEffect(() => {
    if (isOpen) {
      scrollToBottom();
    }
  }, [messages, isOpen, isLoading, processingTool]);

  // --- Gemini Configuration ---

  const getAiClient = () => {
    // @ts-ignore
    const apiKey = (typeof process !== 'undefined' && process.env) ? process.env.API_KEY : undefined;
    if (!apiKey) throw new Error("API Key missing");
    return new GoogleGenAI({ apiKey });
  };

  // Define Tools (Function Calling)
  const taskTools: Tool[] = [
    {
      functionDeclarations: [
        {
          name: "markSubtaskCompleted",
          description: "当用户确认某项工作已完成、做得很好或没问题时，调用此函数将对应的检查项标记为完成。支持模糊匹配。",
          parameters: {
            type: Type.OBJECT,
            properties: {
              keyword: {
                type: Type.STRING,
                description: "从用户描述或清单中提取的关键词（例如：'灯光'、'卫生'、'指甲'）。"
              }
            },
            required: ["keyword"]
          }
        }
      ]
    }
  ];

  const handleSend = async () => {
    if (!inputValue.trim()) return;

    const userText = inputValue;
    const newUserMsg: ChatMessage = { role: 'user', text: userText, timestamp: Date.now() };
    
    setMessages(prev => [...prev, newUserMsg]);
    setInputValue('');
    setIsLoading(true);

    try {
      const ai = getAiClient();
      const model = 'gemini-2.5-flash';

      // 1. Build Context
      // Create a list of current subtasks to help the model match keywords
      const subtaskList = activeTask.subtasks.map(st => 
        `- [${st.completed ? '已完成' : '未完成'}] ID:${st.id} 内容:${st.label}`
      ).join('\n');

      const systemInstruction = `
        System: You are an intelligent Restaurant Operations Assistant (OpsFlow AI).
        Role: Assist the Store Manager in executing the Standard Operating Procedure (SOP).
        Language: Simplified Chinese.
        
        Current Task: "${activeTask.title}"
        Description: "${activeTask.description}"
        Advice Context: "${activeTask.aiGuidancePrompt}"
        
        Current Checklist Items:
        ${subtaskList}

        Capabilities:
        1. Answer questions about standards.
        2. **Crucial**: If the user says they have finished something (e.g., "Lights are on", "Checked uniform"), call the 'markSubtaskCompleted' tool.
        3. Keep responses concise, professional, and encouraging.
      `;

      // 2. Build History for the API call
      // We manually construct the `contents` to include recent history
      const historyContents: Content[] = messages.slice(-8).map(m => ({
        role: m.role,
        parts: [{ text: m.text }]
      }));

      // Add the new user message
      const currentContent: Content = {
        role: 'user',
        parts: [{ text: userText }]
      };

      const request: GenerateContentRequest = {
        model,
        contents: [...historyContents, currentContent],
        config: {
          systemInstruction: systemInstruction,
          tools: taskTools,
        }
      };

      // 3. First API Call
      let result = await ai.models.generateContent(request);
      let response = result.response;

      // 4. Check for Function Calls
      const functionCalls = response.candidates?.[0]?.content?.parts?.filter(p => p.functionCall).map(p => p.functionCall);

      if (functionCalls && functionCalls.length > 0) {
        setProcessingTool(true);
        const functionResponses: Part[] = [];

        for (const call of functionCalls) {
          if (call && call.name === 'markSubtaskCompleted') {
            const args = call.args as any;
            const keyword = args.keyword;
            
            // Execute Logic in Frontend
            const targetSubtask = activeTask.subtasks.find(st => 
              st.label.includes(keyword) || (st.id === keyword)
            );

            let toolResultStr = "";
            
            if (targetSubtask) {
               if (targetSubtask.completed) {
                 toolResultStr = `Subtask '${targetSubtask.label}' was already completed.`;
               } else {
                 onUpdateSubtask(targetSubtask.id, { completed: true });
                 toolResultStr = `Successfully marked '${targetSubtask.label}' as completed.`;
               }
            } else {
               toolResultStr = `Could not find a subtask matching keyword '${keyword}'. Ask user to be more specific.`;
            }

            // Create Function Response Part
            functionResponses.push({
              functionResponse: {
                name: call.name,
                response: { result: toolResultStr }
              }
            });
          }
        }

        // 5. Send Function Response back to Model (Second Turn)
        // We simulate the model's function call turn + our response turn
        const toolRequest: GenerateContentRequest = {
          model,
          contents: [
            ...historyContents,
            currentContent,
            response.candidates![0].content, // The model's "I want to call a function" turn
            { role: 'user', parts: functionResponses } // Our "Here is the result" turn
          ],
          config: { systemInstruction } // Keep context
        };

        const finalResult = await ai.models.generateContent(toolRequest);
        const finalText = finalResult.response.text || "已更新清单状态。";
        
        setMessages(prev => [...prev, { role: 'model', text: finalText, timestamp: Date.now() }]);
        setProcessingTool(false);

      } else {
        // Standard text response
        const text = response.text || "收到。";
        setMessages(prev => [...prev, { role: 'model', text: text, timestamp: Date.now() }]);
      }

    } catch (error: any) {
      console.error(error);
      let errorMsg = "连接中断，请稍后重试。";
      if (error.message && error.message.includes("API Key")) {
        errorMsg = "配置错误：未找到 API 密钥。";
      }
      setMessages(prev => [...prev, { role: 'model', text: errorMsg, timestamp: Date.now() }]);
      setProcessingTool(false);
    } finally {
      setIsLoading(false);
    }
  };

  const handleClearChat = () => {
    if (window.confirm("确定要清空聊天记录吗？")) {
      setMessages([{
        role: 'model',
        text: `你好！我是运营助手。当前正在进行：“${activeTask.title}”。`,
        timestamp: Date.now()
      }]);
    }
  };

  if (!isOpen) {
    return (
      <button 
        onClick={() => setIsOpen(true)}
        className="fixed bottom-6 right-6 bg-slate-900 text-white p-4 rounded-full shadow-lg hover:shadow-xl hover:scale-105 transition-all z-50 flex items-center gap-2 group border border-slate-700"
      >
        <Sparkles className="w-5 h-5 text-blue-400" />
        <span className="max-w-0 overflow-hidden group-hover:max-w-xs transition-all duration-300 font-medium whitespace-nowrap pl-0 group-hover:pl-1">
          AI 助手
        </span>
      </button>
    );
  }

  return (
    <div className="fixed bottom-6 right-6 w-96 bg-white rounded-2xl shadow-2xl border border-slate-200 z-50 flex flex-col overflow-hidden animate-in slide-in-from-bottom-10 fade-in duration-200 h-[500px]">
      {/* Header */}
      <div className="bg-slate-900 text-white p-4 flex justify-between items-center shadow-md">
        <div className="flex items-center gap-3">
          <div className="p-1.5 bg-blue-600 rounded-lg shadow-blue-500/50 shadow-lg">
            <Bot className="w-5 h-5 text-white" />
          </div>
          <div>
            <h3 className="font-bold text-sm">OpsFlow AI</h3>
            <p className="text-[10px] text-slate-400 font-medium tracking-wide uppercase">Gemini 2.5 驱动</p>
          </div>
        </div>
        <div className="flex items-center gap-1">
          <button 
            onClick={handleClearChat} 
            className="p-2 text-slate-400 hover:text-red-400 hover:bg-slate-800 rounded-lg transition-colors"
            title="清空记录"
          >
            <Trash2 className="w-4 h-4" />
          </button>
          <button onClick={() => setIsOpen(false)} className="p-2 text-slate-400 hover:text-white hover:bg-slate-800 rounded-lg transition-colors">
            <X className="w-5 h-5" />
          </button>
        </div>
      </div>

      {/* Chat Area */}
      <div className="flex-1 overflow-y-auto p-4 space-y-4 bg-slate-50 custom-scrollbar">
        {messages.map((msg, idx) => (
          <div key={idx} className={`flex gap-3 ${msg.role === 'user' ? 'flex-row-reverse' : ''} animate-in fade-in slide-in-from-bottom-2 duration-300`}>
            <div className={`w-8 h-8 rounded-full flex items-center justify-center flex-shrink-0 shadow-sm ${msg.role === 'model' ? 'bg-white border border-slate-200 text-blue-600' : 'bg-slate-200 text-slate-600'}`}>
              {msg.role === 'model' ? <Sparkles className="w-4 h-4" /> : <User className="w-4 h-4" />}
            </div>
            <div className={`p-3 rounded-2xl text-sm max-w-[85%] shadow-sm leading-relaxed ${
              msg.role === 'user' 
                ? 'bg-blue-600 text-white rounded-tr-sm' 
                : 'bg-white border border-slate-200 text-slate-700 rounded-tl-sm'
            }`}>
              {msg.text}
            </div>
          </div>
        ))}
        
        {(isLoading || processingTool) && (
          <div className="flex gap-3 animate-pulse">
             <div className="w-8 h-8 rounded-full bg-white border border-slate-200 flex items-center justify-center">
              <Sparkles className="w-4 h-4 text-blue-600" />
             </div>
             <div className="bg-white border border-slate-200 p-3 rounded-2xl rounded-tl-sm text-xs font-medium text-slate-500 flex items-center gap-2">
               {processingTool ? (
                 <>
                   <Wrench className="w-3 h-3 animate-spin text-orange-500" />
                   正在执行操作...
                 </>
               ) : (
                 "思考中..."
               )}
             </div>
          </div>
        )}
        <div ref={messagesEndRef} />
      </div>

      {/* Input */}
      <div className="p-3 bg-white border-t border-slate-100">
        <div className="flex gap-2">
          <input
            type="text"
            value={inputValue}
            onChange={(e) => setInputValue(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && handleSend()}
            placeholder="例如：把检查空调那项勾了..."
            className="flex-1 bg-slate-100 border-0 rounded-xl px-4 py-3 text-sm focus:ring-2 focus:ring-blue-500 focus:bg-white transition-all outline-none text-slate-800 placeholder:text-slate-400"
          />
          <button 
            onClick={handleSend}
            disabled={isLoading || !inputValue.trim()}
            className="bg-slate-900 text-white p-3 rounded-xl hover:bg-slate-800 disabled:opacity-50 transition-all active:scale-95 shadow-lg shadow-slate-200"
          >
            <Send className="w-4 h-4" />
          </button>
        </div>
      </div>
    </div>
  );
};

export default AIAssistant;
