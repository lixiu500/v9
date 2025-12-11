
import React, { useState, useEffect } from 'react';
import { Task, TaskType, MeetingAgenda, TaskStatus, SubTask } from '../types';
import { generateMorningMeeting, evaluatePerformance, getTaskAdvice, getSOPGuidance, verifySopImage } from '../services/geminiService';
import { CheckSquare, Sparkles, AlertCircle, FileText, BarChart3, ChevronRight, Bot, Target, Search, ArrowRight, RefreshCw, MessageSquarePlus, Camera, X, CheckCircle, AlertTriangle, ShieldCheck, PartyPopper } from 'lucide-react';
import { MOCK_YESTERDAY_CONTEXT } from '../constants';

interface TaskWorkspaceProps {
  task: Task;
  onCompleteTask: (taskId: string) => void;
  onUpdateSubtask: (taskId: string, subtaskId: string, updates: Partial<SubTask>) => void;
  onUpdateTaskData: (taskId: string, data: any) => void;
}

// Utility to compress image for mobile optimization
const compressImage = (file: File): Promise<string> => {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.readAsDataURL(file);
    reader.onload = (e) => {
      const img = new Image();
      img.src = e.target?.result as string;
      img.onload = () => {
        const canvas = document.createElement('canvas');
        const ctx = canvas.getContext('2d');
        
        // 800px max is the sweet spot for Gemini 2.5 Flash on mobile networks
        const MAX_SIZE = 800; 
        let width = img.width;
        let height = img.height;

        if (width > height) {
          if (width > MAX_SIZE) {
            height *= MAX_SIZE / width;
            width = MAX_SIZE;
          }
        } else {
          if (height > MAX_SIZE) {
            width *= MAX_SIZE / height;
            height = MAX_SIZE;
          }
        }

        canvas.width = width;
        canvas.height = height;
        
        if (ctx) {
           // White background for PNG transparency safety
           ctx.fillStyle = '#FFFFFF';
           ctx.fillRect(0, 0, width, height);
           ctx.drawImage(img, 0, 0, width, height);
           // 0.7 quality is good balance of text readibility vs size
           resolve(canvas.toDataURL('image/jpeg', 0.7));
        } else {
           reject(new Error("Canvas context failed"));
        }
      };
      img.onerror = () => reject(new Error("Image load failed"));
    };
    reader.onerror = () => reject(new Error("File read failed"));
  });
};

const TaskWorkspace: React.FC<TaskWorkspaceProps> = ({ task, onCompleteTask, onUpdateSubtask, onUpdateTaskData }) => {
  const [isLoading, setIsLoading] = useState(false);
  const [meetingData, setMeetingData] = useState<MeetingAgenda | null>(task.data?.meetingData || null);
  const [advice, setAdvice] = useState<string | null>(null);
  const [reportInput, setReportInput] = useState(task.data?.reportInput || '');
  const [evaluation, setEvaluation] = useState<string | null>(task.data?.evaluation || null);
  
  const [subtaskAdvice, setSubtaskAdvice] = useState<{label: string, content: string} | null>(null);
  const [loadingSubtaskId, setLoadingSubtaskId] = useState<string | null>(null);

  const [meetingContextInput, setMeetingContextInput] = useState(task.data?.contextInput || MOCK_YESTERDAY_CONTEXT);
  
  const [showSuccess, setShowSuccess] = useState(false);
  const [successMessage, setSuccessMessage] = useState("");

  const isEveningMeeting = task.title.includes('晚') || task.title.includes('夕会');

  useEffect(() => {
    const fetchData = async () => {
      if (task.status !== TaskStatus.ACTIVE) return;
      if (task.type === TaskType.CHECKLIST && !advice) {
        const adviceText = await getTaskAdvice(task.title, task.description);
        setAdvice(adviceText);
      }
    };
    fetchData();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [task.id, task.status]);
  
  // Reset success state when task changes
  useEffect(() => {
    setShowSuccess(false);
  }, [task.id]);

  useEffect(() => {
    if (task.type === TaskType.AI_GENERATED_MEETING && (meetingData || meetingContextInput)) {
      onUpdateTaskData(task.id, { meetingData, contextInput: meetingContextInput });
    }
    if (task.type === TaskType.INPUT_REPORT && (reportInput || evaluation)) {
      onUpdateTaskData(task.id, { reportInput, evaluation });
    }
  }, [meetingData, meetingContextInput, reportInput, evaluation, task.id, task.type, onUpdateTaskData]);

  const handleSubtaskToggle = (subtaskId: string, current: boolean) => {
    onUpdateSubtask(task.id, subtaskId, { completed: !current });
  };

  const handleImageUpload = async (subtaskId: string, subtaskLabel: string, e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    // Clear input value immediately so if user selects same file again (after error), it triggers onChange
    e.target.value = ''; 

    if (file) {
      onUpdateSubtask(task.id, subtaskId, { verificationStatus: 'PENDING' });

      try {
         const compressedBase64 = await compressImage(file);
         
         onUpdateSubtask(task.id, subtaskId, { 
           photoUrl: compressedBase64,
           completed: false, 
           verificationStatus: 'PENDING' 
         });

         const result = await verifySopImage(compressedBase64, task.title, subtaskLabel);
         
         if (result.pass) {
           onUpdateSubtask(task.id, subtaskId, { 
             verificationStatus: 'PASS',
             verificationFeedback: result.reason,
             completed: true
           });
         } else {
           onUpdateSubtask(task.id, subtaskId, { 
             verificationStatus: 'FAIL',
             verificationFeedback: result.reason,
             completed: false
           });
         }
      } catch (error: any) {
         console.error("Upload/Verify Error:", error);
         onUpdateSubtask(task.id, subtaskId, { 
           verificationStatus: 'FAIL',
           verificationFeedback: "处理图片失败，请重试",
           completed: false
         });
      }
    }
  };

  const handleManualOverride = (subtaskId: string) => {
    onUpdateSubtask(task.id, subtaskId, {
      verificationStatus: 'MANUAL',
      verificationFeedback: "经理人工强制通过",
      completed: true
    });
  };

  const handleGetSubtaskAdvice = async (subtask: SubTask) => {
    setLoadingSubtaskId(subtask.id);
    try {
      const sopGuidance = await getSOPGuidance(task.title, subtask.label);
      setSubtaskAdvice({ label: subtask.label, content: sopGuidance });
    } catch (e) {
      console.error(e);
    } finally {
      setLoadingSubtaskId(null);
    }
  };

  const handleGenerateMeeting = async () => {
    if (!meetingContextInput.trim()) return;
    setIsLoading(true);
    try {
      const data = await generateMorningMeeting(meetingContextInput);
      setMeetingData(data);
      task.subtasks.forEach(st => {
        if (!st.completed) {
          onUpdateSubtask(task.id, st.id, { completed: true });
        }
      });
    } catch (error: any) {
      console.error(error);
      let msg = "生成失败，请检查网络连接";
      if (error.message?.includes("API_KEY")) msg = "API Key 配置错误";
      if (error.message?.includes("NETWORK_TIMEOUT")) msg = "AI 响应超时，请检查网络并重试";
      if (error.message?.includes("Invalid JSON")) msg = "AI 返回格式异常，请重试";
      
      alert(`⚠️ ${msg}\n\n建议：\n1. 检查网络信号\n2. 稍作等待后重试`);
    } finally {
      setIsLoading(false);
    }
  };

  const handleSubmitReport = async () => {
    if (!reportInput) return;
    setIsLoading(true);
    const evalResult = await evaluatePerformance(reportInput);
    setEvaluation(evalResult);
    setIsLoading(false);
  };
  
  const handleTaskCompletion = () => {
    // 根据任务节点定制表扬话术
    let message = "";

    // 1. 第一个任务：晨会 (ID '1')
    if (task.id === '1' || task.title.includes('晨会')) {
      message = "晨会完成！元气满满的一天开始了！";
    }
    // 2. 最后一个任务：结业报告 (ID '10') 或 报告类型
    else if (task.id === '10' || task.type === TaskType.INPUT_REPORT) {
      message = "今日工作圆满结束，辛苦了！早点休息！";
    }
    // 3. 中间流程：标准鼓励语
    else {
      const commonMessages = [
        "节点已完成，继续保持！",
        "执行到位，效率满分！",
        "太棒了！向下一个目标进发！",
        "标准落地，干得漂亮！"
      ];
      message = commonMessages[Math.floor(Math.random() * commonMessages.length)];
    }

    setSuccessMessage(message);
    setShowSuccess(true);
    setTimeout(() => {
      onCompleteTask(task.id);
    }, 1500);
  };

  const allSubtasksComplete = task.subtasks.every(st => st.completed);
  
  const canComplete = 
    (task.type === TaskType.CHECKLIST && allSubtasksComplete) ||
    (task.type === TaskType.TRAINING && allSubtasksComplete) || 
    (task.type === TaskType.INPUT_REPORT && !!reportInput && reportInput.length > 5) || 
    (task.type === TaskType.AI_GENERATED_MEETING && !!meetingData);

  return (
    <div className="flex-1 h-full overflow-y-auto bg-slate-50/50 p-6 md:p-10 relative scroll-smooth">
      <div className="max-w-4xl mx-auto space-y-8 pb-10">
        
        {/* Header */}
        <div>
          <div className="flex items-center gap-3 text-sm font-semibold text-blue-600 mb-2 uppercase tracking-wide">
            <span className="bg-blue-100 px-2 py-1 rounded-md">{task.timeSlot}</span>
            <ChevronRight className="w-4 h-4" />
            <span>{task.type === TaskType.AI_GENERATED_MEETING ? (isEveningMeeting ? '日新之会 (夕会)' : '日新之会 (晨会)') : task.type.replace(/_/g, ' ')}</span>
          </div>
          <h1 className="text-3xl md:text-4xl font-bold text-slate-900 mb-3">{task.title}</h1>
          <p className="text-lg text-slate-600">{task.description}</p>
        </div>

        {/* Dynamic Content */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
          
          {/* Main Workspace Column */}
          <div className="lg:col-span-2 space-y-6">
            
            {/* Checklist View */}
            {(task.type === TaskType.CHECKLIST || task.type === TaskType.TRAINING) && (
              <div className="bg-white rounded-2xl shadow-sm border border-slate-200 overflow-hidden">
                <div className="p-6 border-b border-slate-100 flex justify-between items-center bg-slate-50">
                  <h3 className="font-semibold text-slate-800 flex items-center gap-2">
                    <CheckSquare className="w-5 h-5 text-blue-500" />
                    执行清单
                  </h3>
                  <span className="text-sm text-slate-500">
                    {task.subtasks.filter(t => t.completed).length}/{task.subtasks.length} 完成
                  </span>
                </div>
                <div className="divide-y divide-slate-100">
                  {task.subtasks.map(subtask => (
                    <div key={subtask.id} className="group p-5 hover:bg-slate-50 transition-colors flex flex-col gap-4">
                      
                      <div className="flex items-center justify-between gap-4">
                        {/* Checkbox and Label */}
                        <label className="flex items-center gap-4 cursor-pointer flex-1 select-none">
                          <div className={`w-6 h-6 rounded-full border-2 flex items-center justify-center transition-all flex-shrink-0 ${
                            subtask.completed ? 'bg-green-500 border-green-500' : 'border-slate-300 group-hover:border-blue-400'
                          }`}>
                            {subtask.completed && <CheckSquare className="w-4 h-4 text-white" />}
                          </div>
                          <input 
                            type="checkbox" 
                            className="hidden" 
                            checked={subtask.completed} 
                            onChange={() => {
                              if (!task.requiresPhotoEvidence || subtask.verificationStatus === 'MANUAL' || subtask.verificationStatus === 'PASS') {
                                handleSubtaskToggle(subtask.id, subtask.completed);
                              }
                            }} 
                            disabled={task.requiresPhotoEvidence && !subtask.completed}
                          />
                          <span className={`text-slate-700 font-medium ${subtask.completed ? 'line-through text-slate-400' : ''}`}>
                            {subtask.label}
                          </span>
                        </label>

                        <div className="flex items-center gap-2">
                           {/* SOP Guidance */}
                           <button
                            onClick={(e) => {
                              e.preventDefault();
                              e.stopPropagation();
                              handleGetSubtaskAdvice(subtask);
                            }}
                            disabled={loadingSubtaskId === subtask.id}
                            className="p-2 bg-indigo-50 text-indigo-600 hover:bg-indigo-100 rounded-lg transition-colors flex items-center gap-1 group/btn border border-indigo-100"
                            title="AI 标准作业指导"
                          >
                            {loadingSubtaskId === subtask.id ? (
                               <RefreshCw className="w-5 h-5 animate-spin" />
                            ) : (
                               <>
                                 <Bot className="w-5 h-5" />
                                 <span className="hidden md:inline text-xs font-bold">SOP</span>
                               </>
                            )}
                          </button>

                          {/* Photo Upload with Logic */}
                          {task.requiresPhotoEvidence && (
                            <div className="flex-shrink-0 relative">
                              <label 
                                htmlFor={`file-${subtask.id}`}
                                className={`flex items-center justify-center w-10 h-10 rounded-lg border transition-all cursor-pointer ${
                                  subtask.photoUrl 
                                    ? 'border-blue-200 bg-blue-50 text-blue-600' 
                                    : 'border-dashed border-slate-300 bg-slate-50 text-slate-400 hover:text-blue-500 hover:border-blue-300'
                                }`} 
                                title={subtask.photoUrl ? "点击重拍" : "拍摄/上传凭证"}
                              >
                                {subtask.verificationStatus === 'PENDING' ? (
                                  <RefreshCw className="w-5 h-5 animate-spin text-blue-500" />
                                ) : (
                                  <Camera className="w-5 h-5" />
                                )}
                              </label>
                              <input 
                                id={`file-${subtask.id}`}
                                type="file" 
                                accept="image/*"
                                capture="environment" 
                                className="hidden" 
                                onChange={(e) => handleImageUpload(subtask.id, subtask.label, e)}
                                disabled={subtask.verificationStatus === 'PENDING'}
                              />
                            </div>
                          )}
                        </div>
                      </div>

                      {/* Verification Status Feedback Area */}
                      {subtask.photoUrl && (
                        <div className="pl-10 animate-in slide-in-from-top-2">
                          <div className="flex gap-4 items-start">
                             <img src={subtask.photoUrl} alt="Evidence" className="w-24 h-24 object-cover rounded-lg border border-slate-200 shadow-sm" />
                             
                             <div className="flex-1">
                               {subtask.verificationStatus === 'PENDING' && (
                                 <div className="bg-blue-50 border border-blue-100 rounded-lg p-3 flex items-center gap-3">
                                   <RefreshCw className="w-5 h-5 text-blue-500 animate-spin" />
                                   <div>
                                     <p className="text-sm font-bold text-blue-800">AI 正在核验 SOP...</p>
                                     <p className="text-xs text-blue-600">正在分析图像 (请勿关闭)...</p>
                                   </div>
                                 </div>
                               )}

                               {subtask.verificationStatus === 'PASS' && (
                                 <div className="bg-green-50 border border-green-100 rounded-lg p-3 flex items-start gap-3">
                                   <ShieldCheck className="w-5 h-5 text-green-600 flex-shrink-0 mt-0.5" />
                                   <div>
                                     <p className="text-sm font-bold text-green-800">核验通过</p>
                                     <p className="text-xs text-green-700 mt-1">{subtask.verificationFeedback || "符合标准"}</p>
                                   </div>
                                 </div>
                               )}

                               {subtask.verificationStatus === 'MANUAL' && (
                                 <div className="bg-slate-100 border border-slate-200 rounded-lg p-3 flex items-start gap-3">
                                   <CheckCircle className="w-5 h-5 text-slate-500 flex-shrink-0 mt-0.5" />
                                   <div>
                                     <p className="text-sm font-bold text-slate-700">人工确认</p>
                                     <p className="text-xs text-slate-500 mt-1">该项目已由经理手动标记为完成。</p>
                                   </div>
                                 </div>
                               )}

                               {subtask.verificationStatus === 'FAIL' && (
                                 <div className="bg-red-50 border border-red-100 rounded-lg p-3">
                                   <div className="flex items-start gap-3 mb-3">
                                     <AlertTriangle className="w-5 h-5 text-red-600 flex-shrink-0 mt-0.5" />
                                     <div>
                                       <p className="text-sm font-bold text-red-800">核验未通过</p>
                                       <p className="text-xs text-red-700 mt-1">{subtask.verificationFeedback}</p>
                                     </div>
                                   </div>
                                   <div className="flex gap-2">
                                     <label 
                                       htmlFor={`file-${subtask.id}`}
                                       className="px-3 py-1.5 bg-white border border-red-200 text-red-600 text-xs font-bold rounded-lg cursor-pointer hover:bg-red-50 transition-colors"
                                     >
                                       重新拍摄
                                     </label>
                                     <button 
                                       onClick={() => handleManualOverride(subtask.id)}
                                       className="px-3 py-1.5 bg-red-100 text-red-800 text-xs font-bold rounded-lg hover:bg-red-200 transition-colors"
                                     >
                                       强制通过
                                     </button>
                                   </div>
                                 </div>
                               )}
                             </div>
                          </div>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* AI Meeting View (Ri Xin Zhi Hui) */}
            {task.type === TaskType.AI_GENERATED_MEETING && (
              <div className="space-y-8">
                <div className="bg-white rounded-2xl shadow-sm border border-slate-200 p-6">
                  <div className="flex items-center gap-2 mb-4 text-slate-800 font-bold">
                    <MessageSquarePlus className="w-5 h-5 text-blue-600" />
                    <h3>{isEveningMeeting ? '今日经营数据录入' : '昨日经营数据录入'}</h3>
                  </div>
                  <p className="text-sm text-slate-500 mb-3">
                    {isEveningMeeting 
                      ? "请输入今天的关键数据、突发问题及需要明日改进的事项。AI 将协助复盘。" 
                      : "请输入昨天的关键数据（销售额、客诉）、异常情况或观察到的问题。AI 将据此生成今天的复盘内容。"}
                  </p>
                  <textarea
                    value={meetingContextInput}
                    onChange={(e) => setMeetingContextInput(e.target.value)}
                    className="w-full h-32 p-4 rounded-xl border border-slate-200 focus:ring-2 focus:ring-blue-500 focus:border-transparent outline-none resize-none text-slate-700 text-sm mb-4 bg-slate-50"
                    placeholder="例如：晚餐A区上菜慢，有两起催菜客诉。厨房洗碗机坏了导致餐具周转慢..."
                  />
                  <div className="flex justify-end">
                    <button
                      onClick={handleGenerateMeeting}
                      disabled={isLoading || !meetingContextInput.trim()}
                      className="bg-blue-600 text-white px-5 py-2.5 rounded-xl font-medium hover:bg-blue-700 transition-colors flex items-center gap-2 shadow-lg shadow-blue-200 disabled:opacity-50 disabled:shadow-none transform active:scale-95"
                    >
                      {isLoading ? (
                        <>
                          <RefreshCw className="w-4 h-4 animate-spin" />
                          AI 正在分析根因...
                        </>
                      ) : (
                        <>
                          <Sparkles className="w-4 h-4" />
                          {isEveningMeeting ? '生成夕会复盘' : '生成晨会内容'}
                        </>
                      )}
                    </button>
                  </div>
                </div>

                {meetingData && (
                  <div className="animate-in fade-in slide-in-from-bottom-6 duration-500 space-y-6">
                    <div className="flex items-center justify-between">
                      <h3 className="text-lg font-bold text-slate-800">生成结果：{isEveningMeeting ? '晚夕会流程' : '今日晨会流程'}</h3>
                      <span className="text-xs bg-green-100 text-green-700 px-2 py-1 rounded-full font-medium">已根据输入定制</span>
                    </div>

                    <div className="bg-gradient-to-r from-blue-700 to-indigo-800 rounded-2xl p-6 text-white shadow-lg relative overflow-hidden">
                      <div className="relative z-10">
                        <div className="flex items-center gap-2 mb-2 opacity-80">
                           <Target className="w-4 h-4" />
                           <span className="text-sm font-medium uppercase tracking-wider">{isEveningMeeting ? '明日改进方向' : '今日聚焦'}</span>
                        </div>
                        <h2 className="text-2xl font-bold">{meetingData.theme}</h2>
                      </div>
                      <Sparkles className="absolute right-4 bottom-[-10px] w-24 h-24 opacity-10" />
                    </div>

                    <div className="grid gap-6">
                      <div className="bg-white rounded-2xl border border-slate-200 p-6 shadow-sm">
                        <h3 className="flex items-center gap-2 font-bold text-slate-800 mb-3 text-sm uppercase tracking-wider">
                          <BarChart3 className="w-4 h-4 text-blue-500" />
                          1.0 会前准备 (数据准备)
                        </h3>
                        <div className="bg-slate-50 p-4 rounded-xl text-slate-700 text-sm leading-relaxed border border-slate-100 whitespace-pre-line">
                          {meetingData.dataSummary}
                        </div>
                      </div>

                      <div className="bg-white rounded-2xl border border-slate-200 p-6 shadow-sm border-l-4 border-l-orange-400">
                        <h3 className="flex items-center gap-2 font-bold text-slate-800 mb-3 text-sm uppercase tracking-wider">
                          <Search className="w-4 h-4 text-orange-500" />
                          2.0 问题复盘 (找根源)
                        </h3>
                        <div className="text-slate-700 text-sm leading-relaxed whitespace-pre-line">
                          <p className="font-medium text-orange-800 mb-2">核心问题与根因：</p>
                          {meetingData.problemAnalysis}
                        </div>
                      </div>

                      <div className="bg-white rounded-2xl border border-slate-200 p-6 shadow-sm border-l-4 border-l-green-500">
                        <h3 className="flex items-center gap-2 font-bold text-slate-800 mb-3 text-sm uppercase tracking-wider">
                          <ArrowRight className="w-4 h-4 text-green-500" />
                          3.0 形成改进项 (落地为王)
                        </h3>
                        <div className="text-slate-700 text-sm leading-relaxed whitespace-pre-line">
                          <p className="font-medium text-green-800 mb-2">{isEveningMeeting ? '明日' : '今日'}具体行动：</p>
                          {meetingData.improvementPlan}
                        </div>
                      </div>
                    </div>

                    <div className="bg-indigo-50 rounded-2xl p-6 border border-indigo-100">
                      <h3 className="text-xs font-bold text-indigo-400 uppercase mb-3 tracking-wider">经理串词参考</h3>
                      <p className="text-indigo-900 leading-relaxed font-medium italic whitespace-pre-line">"{meetingData.script}"</p>
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Report Input View */}
            {task.type === TaskType.INPUT_REPORT && (
              <div className="space-y-4">
                <div className="bg-white rounded-2xl border border-slate-200 p-6 shadow-sm">
                   <label className="block text-sm font-medium text-slate-700 mb-2">每日总结与交接记录</label>
                   <p className="text-xs text-slate-500 mb-3">
                     请确保包含以下内容：<br/>
                     1. 净销售额 (Net Sales)<br/>
                     2. 员工相关问题 (Employee Issues)<br/>
                     3. 设备维修申请 (Repair Requests)
                   </p>
                   <textarea
                    value={reportInput}
                    onChange={(e) => setReportInput(e.target.value)}
                    className="w-full h-40 p-4 rounded-xl border border-slate-200 focus:ring-2 focus:ring-blue-500 focus:border-transparent outline-none resize-none text-slate-700"
                    placeholder="例如：
- 销售额：32,500元
- 员工问题：小张迟到10分钟
- 维修：制冰机异响，需报修"
                   />
                   <div className="mt-4 flex justify-end">
                      <button 
                        onClick={handleSubmitReport}
                        disabled={isLoading || !reportInput}
                        className="bg-slate-900 text-white px-6 py-2.5 rounded-lg font-medium hover:bg-slate-800 transition-colors flex items-center gap-2 disabled:opacity-50"
                      >
                        {isLoading ? <Sparkles className="w-4 h-4 animate-spin" /> : <BarChart3 className="w-4 h-4" />}
                        分析并提交
                      </button>
                   </div>
                </div>

                {evaluation && (
                  <div className="bg-indigo-50 border border-indigo-100 rounded-2xl p-6 animate-in slide-in-from-bottom-5">
                    <div className="flex items-center gap-2 mb-3">
                      <Bot className="w-5 h-5 text-indigo-600" />
                      <h3 className="font-semibold text-indigo-900">AI 顾问反馈</h3>
                    </div>
                    <div className="prose prose-sm prose-indigo whitespace-pre-line">
                      {evaluation}
                    </div>
                  </div>
                )}
              </div>
            )}
            
            {/* Completion Action */}
            <div className="pt-8 border-t border-slate-200">
               <button 
                 onClick={handleTaskCompletion}
                 disabled={!canComplete || showSuccess}
                 className={`w-full py-4 rounded-xl font-bold text-lg shadow-lg transition-all transform active:scale-95 flex items-center justify-center gap-3
                   ${canComplete
                     ? 'bg-blue-600 text-white hover:bg-blue-700 shadow-blue-200' 
                     : 'bg-slate-200 text-slate-400 cursor-not-allowed'}`}
               >
                 <CheckSquare className="w-6 h-6" />
                 {canComplete ? '完成任务并继续' : (task.type === TaskType.INPUT_REPORT ? '请输入总结内容' : '完成所有清单项以继续')}
               </button>
               {!canComplete && (
                 <p className="text-center text-sm text-slate-400 mt-3 flex items-center justify-center gap-1">
                   <AlertCircle className="w-4 h-4" />
                   {task.requiresPhotoEvidence ? '所有拍照任务需经AI核验通过或手动确认' : '完成所有清单项以继续'}
                 </p>
               )}
            </div>

          </div>

          {/* Sidebar */}
          <div className="space-y-6">
            <div className="bg-white rounded-2xl border border-slate-200 p-6 shadow-sm sticky top-6">
               <div className="flex items-center gap-2 mb-4">
                 <div className="p-2 bg-yellow-100 rounded-lg">
                    <Sparkles className="w-4 h-4 text-yellow-600" />
                 </div>
                 <h3 className="font-bold text-slate-800">专业建议 (Pro Tips)</h3>
               </div>
               {advice ? (
                 <div className="space-y-3">
                    <p className="text-sm text-slate-600 leading-relaxed whitespace-pre-line">{advice}</p>
                 </div>
               ) : (
                 <div className="animate-pulse space-y-3">
                   <div className="h-4 bg-slate-100 rounded w-3/4"></div>
                   <div className="h-4 bg-slate-100 rounded w-full"></div>
                   <div className="h-4 bg-slate-100 rounded w-5/6"></div>
                 </div>
               )}
            </div>

            <div className="bg-slate-900 text-white rounded-2xl p-6 relative overflow-hidden">
               <div className="relative z-10">
                 <h4 className="font-bold mb-1">标准操作程序 (SOP)</h4>
                 <p className="text-sm text-slate-400 mb-4">参考指南 #402</p>
                 <button className="text-xs bg-white/10 hover:bg-white/20 transition-colors px-3 py-1.5 rounded-lg flex items-center gap-2">
                   <FileText className="w-3 h-3" />
                   查看文档
                 </button>
               </div>
               <div className="absolute -bottom-4 -right-4 text-slate-800 opacity-20">
                 <FileText className="w-32 h-32" />
               </div>
            </div>
          </div>

        </div>
      </div>

      {subtaskAdvice && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-900/60 p-4 backdrop-blur-sm animate-in fade-in duration-200">
          <div className="bg-white rounded-2xl max-w-lg w-full p-6 shadow-2xl animate-in zoom-in-95 duration-200 border border-slate-200">
            <div className="flex justify-between items-center mb-4 border-b border-slate-100 pb-4">
              <h3 className="text-xl font-bold text-slate-900 flex items-center gap-2">
                <div className="p-2 bg-indigo-100 rounded-lg text-indigo-600">
                   <Bot className="w-5 h-5" />
                </div>
                 SOP 标准作业指导
              </h3>
              <button 
                onClick={() => setSubtaskAdvice(null)}
                className="p-1 hover:bg-slate-100 rounded-full transition-colors"
              >
                <X className="w-6 h-6 text-slate-400 hover:text-slate-600" />
              </button>
            </div>
            <div className="bg-indigo-50 rounded-xl p-3 mb-5 border border-indigo-100 flex items-center gap-3">
               <Target className="w-5 h-5 text-indigo-600" />
               <div>
                  <h4 className="font-bold text-indigo-900 text-sm">当前执行：{subtaskAdvice.label}</h4>
                  <p className="text-indigo-600 text-xs">AI 实时生成的标准操作建议</p>
               </div>
            </div>
            <div className="prose prose-sm text-slate-600 leading-relaxed whitespace-pre-line max-h-[50vh] overflow-y-auto pr-2 custom-scrollbar">
              {subtaskAdvice.content}
            </div>
            <div className="mt-6 pt-4 border-t border-slate-100 flex justify-end">
              <button 
                onClick={() => setSubtaskAdvice(null)}
                className="px-4 py-2 bg-slate-900 text-white rounded-lg hover:bg-slate-800 transition-colors text-sm font-medium"
              >
                我已掌握
              </button>
            </div>
          </div>
        </div>
      )}
      
      {/* Success Overlay */}
       {showSuccess && (
         <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 backdrop-blur-sm animate-in fade-in duration-300">
           <div className="bg-white p-8 rounded-3xl shadow-2xl flex flex-col items-center animate-in zoom-in-50 duration-300 transform scale-110">
             <div className="w-20 h-20 bg-green-100 rounded-full flex items-center justify-center mb-4 animate-bounce">
               {/* Use PartyPopper for a bit more fun if available, otherwise CheckCircle2 */}
               <PartyPopper className="w-10 h-10 text-green-600" /> 
             </div>
             <h3 className="text-2xl font-bold text-slate-800 mb-1 text-center">
               {successMessage}
             </h3>
             <p className="text-slate-500 font-medium">任务已完成</p>
           </div>
         </div>
       )}
    </div>
  );
};

export default TaskWorkspace;
