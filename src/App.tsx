import React, { useState, useEffect, useRef } from 'react';
import { 
  Send, 
  Globe, 
  Terminal,
  CheckCircle2, 
  AlertCircle, 
  Loader2, 
  RefreshCw,
  Activity,
  Webhook,
  ExternalLink,
  Eye
} from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';

interface LogEntry {
  message: string;
  type: 'info' | 'error' | 'success' | 'warning';
  timestamp: string;
  isBusy?: boolean;
}

export default function App() {
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [isSending, setIsSending] = useState(false);
  const [isWorkerBusy, setIsWorkerBusy] = useState(false);
  const [screenshotUrl, setScreenshotUrl] = useState<string | null>(null);
  const [formData, setFormData] = useState({
    note_fiscal: '',
    callback_url: 'https://webhook.site/placeholder',
    days_back: 15,
    fiscal_doc_no: '',
    series_no: '',
    status: 'Rejeitado',
    job: '',
    headless: true,
    debug: false
  });
  const logEndRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const eventSource = new EventSource('/api/logs');
    eventSource.onmessage = (event) => {
      const log: LogEntry = JSON.parse(event.data);
      setLogs(prev => [...prev, log]);
      if (log.isBusy !== undefined) {
        setIsWorkerBusy(log.isBusy);
      }
    };
    return () => eventSource.close();
  }, []);

  useEffect(() => {
    // logEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [logs]);

  useEffect(() => {
    let interval: any;
    if (isWorkerBusy) {
      const refreshRate = formData.debug ? 1000 : 3000;
      interval = setInterval(() => {
        setScreenshotUrl(`/api/screenshot?t=${Date.now()}`);
      }, refreshRate);
    }
    return () => clearInterval(interval);
  }, [isWorkerBusy, formData.debug]);

  const refreshScreenshot = () => {
    setScreenshotUrl(`/api/screenshot?t=${Date.now()}`);
  };

  const triggerWebhook = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSending(true);
    
    try {
      const response = await fetch('/process-note', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(formData)
      });
      
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Failed to trigger task');
      
      setLogs(prev => [...prev, {
        message: `Task Completed Successfully! Execution Time: ${result.metadata?.execution_time || 'N/A'}`,
        type: 'success',
        timestamp: new Date().toISOString()
      }]);
    } catch (error: any) {
      setLogs(prev => [...prev, {
        message: `Error: ${error.message}`,
        type: 'error',
        timestamp: new Date().toISOString()
      }]);
    } finally {
      setIsSending(false);
    }
  };

  const stopWorker = async () => {
    try {
      await fetch('/stop-worker', { method: 'POST' });
      setLogs(prev => [...prev, {
        message: 'Stop signal sent to worker.',
        type: 'warning',
        timestamp: new Date().toISOString()
      }]);
    } catch (error: any) {
      console.error('Failed to stop worker:', error);
    }
  };

  return (
    <div className="min-h-screen bg-[#0a0a0a] text-zinc-100 font-sans selection:bg-emerald-500/30">
      {/* Header */}
      <header className="border-b border-zinc-800 bg-black/50 backdrop-blur-md sticky top-0 z-50">
        <div className="max-w-7xl mx-auto px-6 h-16 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="w-8 h-8 bg-emerald-500 rounded-lg flex items-center justify-center shadow-[0_0_15px_rgba(16,185,129,0.4)]">
              <RefreshCw className="w-5 h-5 text-black" />
            </div>
            <h1 className="text-lg font-semibold tracking-tight">Double Abort RPA Service</h1>
          </div>
          <div className="flex items-center gap-4">
            <div className="flex items-center gap-2 px-3 py-1 bg-zinc-900 rounded-full border border-zinc-800">
              <div className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
              <span className="text-xs font-medium text-zinc-400 uppercase tracking-widest">
                Worker Online
              </span>
            </div>
          </div>
        </div>
      </header>

      <main className="max-w-7xl mx-auto px-6 py-8 grid grid-cols-1 lg:grid-cols-12 gap-8">
        {/* Left Column: Simulator */}
        <div className="lg:col-span-5 space-y-6">
          <section className="bg-zinc-900/50 border border-zinc-800 rounded-2xl p-6 shadow-xl">
            <div className="mb-6">
              <h2 className="text-xl font-bold flex items-center gap-2">
                <Activity className="w-5 h-5 text-emerald-500" />
                Task Simulator
              </h2>
              <p className="text-zinc-500 text-sm mt-1">Trigger the "Double Abort" flow manually</p>
            </div>

            <form onSubmit={triggerWebhook} className="space-y-4">
              <div>
                <label className="block text-[10px] font-black uppercase tracking-widest text-zinc-500 mb-1.5">Note Fiscal (DocKey)</label>
                <input 
                  type="text"
                  value={formData.note_fiscal}
                  onChange={e => setFormData({...formData, note_fiscal: e.target.value})}
                  className="w-full bg-zinc-950 border border-zinc-800 rounded-xl px-4 py-3 text-sm focus:outline-none focus:border-emerald-500/50 transition-colors"
                  placeholder="44-digit access key"
                />
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-[10px] font-black uppercase tracking-widest text-zinc-500 mb-1.5">Doc Number</label>
                  <input 
                    type="text"
                    value={formData.fiscal_doc_no}
                    onChange={e => setFormData({...formData, fiscal_doc_no: e.target.value})}
                    className="w-full bg-zinc-950 border border-zinc-800 rounded-xl px-4 py-3 text-sm focus:outline-none focus:border-emerald-500/50 transition-colors"
                    placeholder="Nº Documento"
                  />
                </div>
                <div>
                  <label className="block text-[10px] font-black uppercase tracking-widest text-zinc-500 mb-1.5">Series</label>
                  <input 
                    type="text"
                    value={formData.series_no}
                    onChange={e => setFormData({...formData, series_no: e.target.value})}
                    className="w-full bg-zinc-950 border border-zinc-800 rounded-xl px-4 py-3 text-sm focus:outline-none focus:border-emerald-500/50 transition-colors"
                    placeholder="Série"
                  />
                </div>
              </div>

              <div>
                <label className="block text-[10px] font-black uppercase tracking-widest text-zinc-500 mb-1.5">Status</label>
                <select 
                  value={formData.status}
                  onChange={e => setFormData({...formData, status: e.target.value})}
                  className="w-full bg-zinc-950 border border-zinc-800 rounded-xl px-4 py-3 text-sm focus:outline-none focus:border-emerald-500/50 transition-colors appearance-none"
                >
                  <option value="Todos">Todos</option>
                  <option value="Rejeitado">Rejeitado</option>
                  <option value="Autorizado">Autorizado</option>
                </select>
              </div>

              <div>
                <label className="block text-[10px] font-black uppercase tracking-widest text-zinc-500 mb-1.5">Job Number</label>
                <input 
                  type="text"
                  value={formData.job}
                  onChange={e => setFormData({...formData, job: e.target.value})}
                  className="w-full bg-zinc-950 border border-zinc-800 rounded-xl px-4 py-3 text-sm focus:outline-none focus:border-emerald-500/50 transition-colors"
                  placeholder="e.g. 1003 or 1"
                />
              </div>

              <div>
                <label className="block text-[10px] font-black uppercase tracking-widest text-zinc-500 mb-1.5">Days Back <span className="text-red-500">*</span></label>
                <input 
                  type="number"
                  value={formData.days_back}
                  onChange={e => setFormData({...formData, days_back: parseInt(e.target.value) || 0})}
                  className="w-full bg-zinc-950 border border-zinc-800 rounded-xl px-4 py-3 text-sm focus:outline-none focus:border-emerald-500/50 transition-colors"
                  min="1"
                  max="365"
                  required
                />
              </div>
              <div>
                <label className="block text-[10px] font-black uppercase tracking-widest text-zinc-500 mb-1.5">Callback URL</label>
                <input 
                  type="url"
                  value={formData.callback_url}
                  onChange={e => setFormData({...formData, callback_url: e.target.value})}
                  className="w-full bg-zinc-950 border border-zinc-800 rounded-xl px-4 py-3 text-sm focus:outline-none focus:border-emerald-500/50 transition-colors"
                  placeholder="https://webhook.site/..."
                />
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div className="flex items-center justify-between p-3 bg-zinc-950 border border-zinc-800 rounded-xl">
                  <span className="text-[10px] font-black uppercase tracking-widest text-zinc-500">Headless</span>
                  <button
                    type="button"
                    onClick={() => setFormData({...formData, headless: !formData.headless})}
                    className={`w-10 h-5 rounded-full transition-colors relative ${formData.headless ? 'bg-emerald-500' : 'bg-zinc-800'}`}
                  >
                    <div className={`absolute top-1 w-3 h-3 rounded-full bg-white transition-all ${formData.headless ? 'right-1' : 'left-1'}`} />
                  </button>
                </div>
                <div className="flex items-center justify-between p-3 bg-zinc-950 border border-zinc-800 rounded-xl">
                  <span className="text-[10px] font-black uppercase tracking-widest text-zinc-500">Debug Mode</span>
                  <button
                    type="button"
                    onClick={() => setFormData({...formData, debug: !formData.debug})}
                    className={`w-10 h-5 rounded-full transition-colors relative ${formData.debug ? 'bg-emerald-500' : 'bg-zinc-800'}`}
                  >
                    <div className={`absolute top-1 w-3 h-3 rounded-full bg-white transition-all ${formData.debug ? 'right-1' : 'left-1'}`} />
                  </button>
                </div>
              </div>

              <div className="flex gap-4 mt-4">
                <button
                  type="submit"
                  disabled={isSending || isWorkerBusy}
                  className={`flex-1 flex items-center justify-center gap-2 px-6 py-4 rounded-xl font-bold transition-all ${
                    isSending || isWorkerBusy
                      ? 'bg-zinc-800 text-zinc-500 cursor-not-allowed' 
                      : 'bg-emerald-500 text-black hover:bg-emerald-400 active:scale-95 shadow-[0_0_20px_rgba(16,185,129,0.2)]'
                  }`}
                >
                  {isSending ? <Loader2 className="w-5 h-5 animate-spin" /> : <Send className="w-5 h-5" />}
                  {isSending ? 'Queuing...' : 'Trigger RPA'}
                </button>

                {isWorkerBusy && (
                  <button
                    type="button"
                    onClick={stopWorker}
                    className="px-6 py-4 bg-red-500/10 text-red-500 border border-red-500/20 rounded-xl font-bold hover:bg-red-500/20 transition-all active:scale-95"
                  >
                    Stop
                  </button>
                )}
              </div>
            </form>
          </section>

          <section className="bg-zinc-900/50 border border-zinc-800 rounded-2xl p-6">
            <h3 className="text-sm font-bold uppercase tracking-widest text-zinc-500 mb-4">Service Specs</h3>
            <div className="space-y-3">
              <div className="p-3 bg-zinc-950 rounded-lg border border-zinc-800">
                <p className="text-[10px] text-zinc-600 uppercase font-black">Auth Strategy</p>
                <p className="text-emerald-500 font-mono text-sm">Multi-Stage + StorageState</p>
              </div>
              <div className="p-3 bg-zinc-950 rounded-lg border border-zinc-800">
                <p className="text-[10px] text-zinc-600 uppercase font-black">Proxy</p>
                <p className="text-zinc-400 font-mono text-sm">10.141.6.12:80</p>
              </div>
            </div>
          </section>
        </div>

        {/* Right Column: Terminal Logs & Live View */}
        <div className="lg:col-span-7 flex flex-col gap-6 h-[calc(100vh-160px)]">
          {/* Live View */}
          <div className="bg-zinc-950 border border-zinc-800 rounded-2xl overflow-hidden shadow-2xl h-1/2 relative group">
            <div className="absolute top-4 left-4 z-10 flex items-center gap-2 px-3 py-1.5 bg-black/80 backdrop-blur-md rounded-full border border-zinc-800">
              <Eye className="w-3 h-3 text-emerald-500" />
              <span className="text-[10px] font-black uppercase tracking-widest text-zinc-300">Live Browser View</span>
            </div>

            <div className="absolute top-4 right-4 z-10 flex items-center gap-2">
              <button 
                onClick={refreshScreenshot}
                className="p-1.5 bg-black/80 backdrop-blur-md rounded-lg border border-zinc-800 text-zinc-400 hover:text-emerald-500 transition-colors"
                title="Refresh Screenshot"
              >
                <RefreshCw className={`w-3 h-3 ${isWorkerBusy ? 'animate-spin' : ''}`} />
              </button>
            </div>
            
            {screenshotUrl ? (
              <img 
                src={screenshotUrl} 
                alt="Live View" 
                className="w-full h-full object-contain bg-zinc-900"
                referrerPolicy="no-referrer"
                onError={() => setScreenshotUrl(null)}
              />
            ) : (
              <div className="w-full h-full flex flex-col items-center justify-center bg-zinc-900/50 text-zinc-700 space-y-3">
                <div className="w-16 h-16 rounded-full border-2 border-dashed border-zinc-800 flex items-center justify-center">
                  <Eye className="w-8 h-8 opacity-20" />
                </div>
                <p className="text-xs font-medium italic">Live view active during task execution</p>
              </div>
            )}
            
            {isWorkerBusy && (
              <div className="absolute bottom-4 right-4 flex items-center gap-2 px-2 py-1 bg-emerald-500/10 rounded-md border border-emerald-500/20">
                <div className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
                <span className="text-[8px] font-bold text-emerald-500 uppercase">Streaming</span>
              </div>
            )}
          </div>

          {/* Console */}
          <div className="bg-zinc-950 border border-zinc-800 rounded-2xl flex-1 flex flex-col overflow-hidden shadow-2xl h-1/2">
            <div className="px-4 py-3 border-b border-zinc-800 bg-zinc-900/50 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Terminal className="w-4 h-4 text-zinc-500" />
                <span className="text-xs font-bold uppercase tracking-widest text-zinc-400">Worker Console</span>
              </div>
              <button 
                onClick={() => setLogs([])}
                className="text-[10px] font-bold text-zinc-600 hover:text-zinc-400 uppercase tracking-tighter"
              >
                Clear Console
              </button>
            </div>
            
            <div className="flex-1 overflow-y-auto p-6 font-mono text-sm space-y-2 scrollbar-thin scrollbar-thumb-zinc-800">
              {logs.length === 0 && (
                <div className="h-full flex flex-col items-center justify-center text-zinc-700 space-y-2">
                  <Terminal className="w-12 h-12 opacity-20" />
                  <p className="text-xs italic">Waiting for incoming tasks...</p>
                </div>
              )}
              <AnimatePresence initial={false}>
                {logs.map((log, i) => (
                  <motion.div
                    key={i}
                    initial={{ opacity: 0, x: -5 }}
                    animate={{ opacity: 1, x: 0 }}
                    className="flex gap-3 leading-relaxed"
                  >
                    <span className="text-zinc-600 shrink-0">[{new Date(log.timestamp).toLocaleTimeString()}]</span>
                    <span className={`
                      ${log.type === 'error' ? 'text-red-400' : ''}
                      ${log.type === 'success' ? 'text-emerald-400' : ''}
                      ${log.type === 'warning' ? 'text-amber-400' : ''}
                      ${log.type === 'info' ? 'text-zinc-300' : ''}
                    `}>
                      {log.type === 'error' && <AlertCircle className="w-3 h-3 inline mr-1 -mt-0.5" />}
                      {log.type === 'success' && <CheckCircle2 className="w-3 h-3 inline mr-1 -mt-0.5" />}
                      {log.message}
                    </span>
                  </motion.div>
                ))}
              </AnimatePresence>
              <div ref={logEndRef} />
            </div>
          </div>
        </div>
      </main>
    </div>
  );
}
