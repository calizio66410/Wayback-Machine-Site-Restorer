import { useState, useRef, FormEvent } from "react";
import axios from "axios";
import { format, parse } from "date-fns";
import { motion, AnimatePresence } from "motion/react";
import { 
  Search, 
  ArchiveRestore, 
  Play, 
  Download, 
  Monitor, 
  Activity, 
  Clock, 
  AlertCircle,
  Loader2,
  CheckCircle2,
  RefreshCcw
} from "lucide-react";
import type { Snapshot } from "./types";
import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export default function App() {
  const [url, setUrl] = useState("");
  const [isScanning, setIsScanning] = useState(false);
  const [snapshots, setSnapshots] = useState<Snapshot[]>([]);
  const [selectedSnapshot, setSelectedSnapshot] = useState<Snapshot | null>(null);
  
  const [previewHtml, setPreviewHtml] = useState<string | null>(null);
  const [isPreviewLoading, setIsPreviewLoading] = useState(false);
  const [isDownloading, setIsDownloading] = useState(false);
  
  const [error, setError] = useState<string | null>(null);

  const handleScan = async (e: FormEvent) => {
    e.preventDefault();
    if (!url) return;

    setIsScanning(true);
    setError(null);
    setSnapshots([]);
    setSelectedSnapshot(null);
    setPreviewHtml(null);

    try {
      // Basic URL verification to add protocol if missing
      let scanUrl = url.trim();
      if (!/^https?:\/\//i.test(scanUrl)) {
        scanUrl = "http://" + scanUrl;
      }
      
      const res = await axios.get(`/api/snapshots?url=${encodeURIComponent(scanUrl)}`);
      
      if (res.data.length === 0) {
        setError("No snapshots found for this URL with successful status code.");
      } else {
        setSnapshots(res.data);
      }
    } catch (err: any) {
      setError("Failed to fetch snapshots. Try a simpler URL.");
    } finally {
      setIsScanning(false);
    }
  };

  const handlePreview = async (snapshot: Snapshot) => {
    setSelectedSnapshot(snapshot);
    setIsPreviewLoading(true);
    setError(null);
    try {
      const res = await axios.post("/api/preview", {
        url: snapshot.original,
        timestamp: snapshot.timestamp,
      });
      setPreviewHtml(res.data);
    } catch (err: any) {
      setError("Failed to load preview for this snapshot.");
      setPreviewHtml(null);
    } finally {
      setIsPreviewLoading(false);
    }
  };

  const handleDownload = async (snapshot: Snapshot) => {
    setIsDownloading(true);
    try {
      const res = await axios.post(
        "/api/rebuild/export",
        {
          url: snapshot.original,
          timestamp: snapshot.timestamp,
        },
        { responseType: "blob" }
      );
      
      const blobUrl = window.URL.createObjectURL(new Blob([res.data]));
      const link = document.createElement("a");
      link.href = blobUrl;
      link.setAttribute("download", `restored_${snapshot.timestamp}.zip`);
      document.body.appendChild(link);
      link.click();
      link.parentNode?.removeChild(link);
      window.URL.revokeObjectURL(blobUrl);

    } catch (err) {
      setError("Failed to export site. It may be too large or have restricted assets.");
    } finally {
      setIsDownloading(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 font-sans selection:bg-indigo-200">
      {/* Header */}
      <header className="bg-white border-b border-slate-200 sticky top-0 z-10 shadow-sm relative overflow-hidden">
         <div className="absolute top-0 inset-x-0 h-1 bg-gradient-to-r from-indigo-500 to-cyan-400" />
         <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between">
           <div className="flex items-center gap-2">
             <ArchiveRestore className="w-6 h-6 text-indigo-600" />
             <h1 className="font-semibold text-lg tracking-tight">Wayback Site Restorer</h1>
           </div>
           
           <div className="text-sm font-medium text-slate-500 flex items-center gap-2">
             <Activity className="w-4 h-4 text-green-500" /> System Online
           </div>
         </div>
      </header>

      <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 w-full flex flex-col lg:flex-row gap-8">
        
        {/* Left Column: Controls & Timeline */}
        <div className="w-full lg:w-1/3 flex flex-col gap-6">
          
          <div className="bg-white rounded-xl shadow-sm border border-slate-200 p-6">
            <h2 className="text-sm font-bold uppercase tracking-wider text-slate-400 mb-4 flex items-center gap-2">
               Target Acquisition
            </h2>
            <form onSubmit={handleScan} className="flex flex-col gap-4">
              <div className="relative">
                <Search className="w-5 h-5 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  placeholder="e.g. ycombinator.com"
                  className="w-full pl-10 pr-4 py-3 bg-slate-50 border border-slate-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:border-transparent transition-all"
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                  disabled={isScanning}
                />
              </div>
              
              <button
                type="submit"
                disabled={isScanning || !url}
                className="w-full py-3 px-4 bg-slate-900 text-white rounded-lg text-sm font-medium hover:bg-slate-800 disabled:opacity-50 disabled:cursor-not-allowed transition-colors shadow-sm flex items-center justify-center gap-2"
              >
                {isScanning ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" /> Scanning Archive
                  </>
                ) : (
                  <>
                    <Search className="w-4 h-4" /> Scan Archive
                  </>
                )}
              </button>
            </form>

            <AnimatePresence>
              {error && (
                <motion.div 
                  initial={{ opacity: 0, y: -10 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0 }}
                  className="mt-4 p-3 bg-red-50 border border-red-200 rounded-lg text-sm text-red-600 flex gap-2 items-start"
                >
                  <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" />
                  <span>{error}</span>
                </motion.div>
              )}
            </AnimatePresence>
          </div>

          {/* Snapshots Timeline */}
          {snapshots.length > 0 && (
            <div className="bg-white rounded-xl shadow-sm border border-slate-200 p-6 flex-1 flex flex-col min-h-[400px]">
              <div className="flex items-center justify-between mb-4">
                <h2 className="text-sm font-bold uppercase tracking-wider text-slate-400 flex items-center gap-2">
                   Available Snapshots
                </h2>
                <span className="text-xs font-semibold bg-indigo-50 text-indigo-600 px-2 py-1 rounded-full">
                  {snapshots.length}
                </span>
              </div>
              
              <div className="flex-1 overflow-y-auto pr-2 pb-4 space-y-3 custom-scrollbar">
                 {snapshots.map((snap, index) => {
                    // parse "YYYYMMDDHHMMSS"
                    let parsedDate = new Date();
                    try {
                       parsedDate = parse(snap.timestamp, 'yyyyMMddHHmmss', new Date());
                    } catch(e) {}
                    
                    const isSelected = selectedSnapshot?.timestamp === snap.timestamp;
                    
                    return (
                      <button
                        key={`${snap.timestamp}-${index}`}
                        onClick={() => handlePreview(snap)}
                        className={cn(
                          "w-full text-left p-3 rounded-lg border transition-all text-sm group flex items-start gap-3",
                          isSelected 
                            ? "bg-indigo-50 border-indigo-200 ring-1 ring-indigo-500" 
                            : "bg-white border-slate-200 hover:border-indigo-300 hover:shadow-sm"
                        )}
                      >
                         <div className={cn(
                            "w-8 h-8 rounded-full flex items-center justify-center shrink-0 mt-0.5",
                            isSelected ? "bg-indigo-100 text-indigo-600" : "bg-slate-100 text-slate-500 group-hover:bg-indigo-50 group-hover:text-indigo-500"
                         )}>
                            <Clock className="w-4 h-4" />
                         </div>
                         <div>
                            <div className="font-semibold text-slate-900">
                               {format(parsedDate, "MMM d, yyyy")}
                            </div>
                            <div className="text-xs text-slate-500 mt-0.5 flex gap-2 items-center">
                               {format(parsedDate, "HH:mm")} • {snap.mimetype ? snap.mimetype.split(';')[0] : 'unknown'}
                            </div>
                         </div>
                      </button>
                    );
                 })}
              </div>
            </div>
          )}

        </div>

        {/* Right Column: Preview & Rebuild Stats */}
        <div className="flex-1 flex flex-col gap-6 h-[80vh] lg:h-[calc(100vh-120px)]">
           <div className="bg-white rounded-xl shadow-sm border border-slate-200 p-4 h-full flex flex-col overflow-hidden">
              <div className="flex items-center justify-between mb-4 px-2">
                 <div className="flex flex-col">
                    <h2 className="text-sm font-bold uppercase tracking-wider text-slate-400 flex items-center gap-2">
                      Live Preview & Actions
                    </h2>
                    {selectedSnapshot ? (
                       <div className="text-sm text-slate-800 font-medium mt-1">
                          Snapshot: {selectedSnapshot.timestamp}
                       </div>
                    ) : (
                       <div className="text-sm text-slate-400 mt-1">
                          No snapshot selected
                       </div>
                    )}
                 </div>

                 {selectedSnapshot && (
                    <button
                      onClick={() => handleDownload(selectedSnapshot)}
                      disabled={isDownloading}
                      className="py-2 px-4 bg-indigo-600 text-white rounded-lg text-sm font-medium hover:bg-indigo-700 disabled:opacity-50 transition-colors shadow-sm flex items-center gap-2"
                    >
                      {isDownloading ? (
                        <Loader2 className="w-4 h-4 animate-spin" /> 
                      ) : (
                        <Download className="w-4 h-4" />
                      )}
                      {isDownloading ? "Rebuilding ZIP..." : "Rebuild & Download ZIP"}
                    </button>
                 )}
              </div>

              <div className="flex-1 bg-slate-100 rounded-lg border border-slate-200 relative overflow-hidden flex items-center justify-center">
                 {isPreviewLoading ? (
                    <div className="flex flex-col items-center text-slate-500">
                       <Loader2 className="w-8 h-8 animate-spin mb-4" />
                       <p className="text-sm font-medium">Reconstructing DOM...</p>
                    </div>
                 ) : previewHtml ? (
                    <iframe
                      className="w-full h-full bg-white"
                      title="Preview"
                      srcDoc={previewHtml}
                      sandbox="allow-scripts allow-same-origin"
                    />
                 ) : (
                    <div className="flex flex-col items-center text-slate-400">
                       <Monitor className="w-12 h-12 mb-4 opacity-50" />
                       <p className="text-sm font-medium">Select a snapshot to preview</p>
                    </div>
                 )}
              </div>
           </div>
        </div>
      </main>

    </div>
  );
}
