import { useCallback, useEffect, useState } from 'react';
import { AlertCircle, CheckCircle2, X } from 'lucide-react';
import type {
  AnalysisReport as AnalysisReportType,
  AppView,
  ProductCategoryType,
} from './types/purebowl';
import { Navbar } from './components/Navbar';
import { Footer } from './components/Footer';
import { HeroLanding } from './components/HeroLanding';
import { ScannerWorkspace } from './components/ScannerWorkspace';
import { AnalysisReport } from './components/AnalysisReport';
import { CompareView } from './components/CompareView';
import { HistoryView } from './components/HistoryView';
import { DashboardView } from './components/DashboardView';
import { StandardsView } from './components/StandardsView';

interface ToastState {
  type: 'success' | 'error';
  message: string;
}

export default function App() {
  const [view, setView] = useState<AppView>('home');
  const [scannerCategory, setScannerCategory] = useState<ProductCategoryType>('infant');
  const [activeReport, setActiveReport] = useState<AnalysisReportType | null>(null);
  const [reports, setReports] = useState<AnalysisReportType[]>([]);
  const [historyLoading, setHistoryLoading] = useState<boolean>(true);
  const [compareIds, setCompareIds] = useState<string[]>([]);
  const [toast, setToast] = useState<ToastState | null>(null);

  const showToast = useCallback((type: ToastState['type'], message: string) => {
    setToast({ type, message });
  }, []);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 4000);
    return () => clearTimeout(timer);
  }, [toast]);

  const fetchHistory = useCallback(async () => {
    setHistoryLoading(true);
    try {
      const response = await fetch('/api/history');
      if (!response.ok) throw new Error('Failed to load history');
      const data = await response.json();
      if (data.ok && Array.isArray(data.reports)) {
        setReports(data.reports as AnalysisReportType[]);
      }
    } catch {
      // Quietly keep empty array if offline; user can still scan
    } finally {
      setHistoryLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchHistory();
  }, [fetchHistory]);

  const navigate = (next: AppView) => {
    setView(next);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleStartScan = (category?: ProductCategoryType) => {
    if (category) {
      setScannerCategory(category);
    }
    setView('scanner');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleAnalysisComplete = (report: AnalysisReportType) => {
    setActiveReport(report);
    if (!report.isDemo) {
      setReports((prev) => [report, ...prev.filter((r) => r.id !== report.id)]);
    }
    setView('report');
    window.scrollTo({ top: 0, behavior: 'smooth' });
    showToast(
      'success',
      report.isDemo
        ? 'Demonstration analysis complete. Save it to history if you want to compare it.'
        : 'Analysis complete and saved to your scan history.'
    );
  };

  const handleSaveToHistory = async (report: AnalysisReportType) => {
    try {
      const response = await fetch('/api/history', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ report }),
      });
      const data = await response.json();
      if (!response.ok || !data.ok) {
        showToast('error', data.message || 'Could not save report to history.');
        return;
      }
      const saved = data.report as AnalysisReportType;
      setReports((prev) => [saved, ...prev.filter((r) => r.id !== saved.id)]);
      if (activeReport?.id === saved.id) setActiveReport(saved);
      showToast('success', 'Report saved to scan history.');
    } catch {
      showToast('error', 'Network error while saving report.');
    }
  };

  const handleToggleFavorite = async (report: AnalysisReportType) => {
    const nextFav = !report.isFavorite;
    const existsInHistory = reports.some((r) => r.id === report.id);

    if (!existsInHistory) {
      await handleSaveToHistory({ ...report, isFavorite: nextFav });
      return;
    }

    try {
      const response = await fetch(`/api/history/${encodeURIComponent(report.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ isFavorite: nextFav }),
      });
      const data = await response.json();
      if (!response.ok || !data.ok) {
        showToast('error', data.message || 'Could not update favourite status.');
        return;
      }
      const updated = data.report as AnalysisReportType;
      setReports((prev) => prev.map((r) => (r.id === updated.id ? updated : r)));
      if (activeReport?.id === updated.id) setActiveReport(updated);
      showToast(
        'success',
        nextFav ? 'Added to saved favourites.' : 'Removed from saved favourites.'
      );
    } catch {
      showToast('error', 'Network error while updating favourite.');
    }
  };

  const handleDeleteReport = async (id: string) => {
    try {
      const response = await fetch(`/api/history/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      });
      const data = await response.json();
      if (!response.ok || !data.ok) {
        showToast('error', data.message || 'Could not delete report.');
        return;
      }
      setReports((prev) => prev.filter((r) => r.id !== id));
      setCompareIds((prev) => prev.filter((x) => x !== id));
      if (activeReport?.id === id) {
        setActiveReport(null);
        setView('history');
      }
      showToast('success', 'Scan removed from history.');
    } catch {
      showToast('error', 'Network error while deleting report.');
    }
  };

  const handleAddToCompare = async (report: AnalysisReportType) => {
    let target = report;
    if (!reports.some((r) => r.id === report.id)) {
      await handleSaveToHistory(report);
      target = report;
    }

    setCompareIds((prev) => {
      const sameCategory = prev.filter((id) => {
        const match = reports.find((r) => r.id === id);
        return match && match.categoryType === target.categoryType;
      });
      if (sameCategory.includes(target.id)) return sameCategory;
      return [...sameCategory, target.id].slice(-4);
    });
    setView('compare');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const isActiveSaved = activeReport
    ? reports.some((r) => r.id === activeReport.id)
    : false;

  return (
    <div className="min-h-screen flex flex-col bg-white text-[#13231C]">
      <Navbar
        currentView={view}
        onNavigate={navigate}
        onStartScan={handleStartScan}
      />

      <main className="flex-1">
        {view === 'home' && (
          <HeroLanding
            onStartScan={handleStartScan}
            onNavigate={navigate}
            totalScans={reports.length}
          />
        )}

        {view === 'scanner' && (
          <ScannerWorkspace
            initialCategory={scannerCategory}
            onCategoryChange={setScannerCategory}
            onAnalysisComplete={handleAnalysisComplete}
          />
        )}

        {view === 'report' && activeReport && (
          <AnalysisReport
            report={activeReport}
            isSavedInHistory={isActiveSaved}
            onBack={() => navigate('scanner')}
            onToggleFavorite={handleToggleFavorite}
            onSaveToHistory={handleSaveToHistory}
            onAddToCompare={handleAddToCompare}
          />
        )}

        {view === 'compare' && (
          <CompareView
            reports={reports}
            selectedIds={compareIds}
            onSelectionChange={setCompareIds}
            onGoToScanner={handleStartScan}
          />
        )}

        {view === 'history' && (
          <HistoryView
            reports={reports}
            loading={historyLoading}
            onOpenReport={(r) => {
              setActiveReport(r);
              navigate('report');
            }}
            onToggleFavorite={handleToggleFavorite}
            onDeleteReport={handleDeleteReport}
            onCompareReport={handleAddToCompare}
            onGoToScanner={handleStartScan}
          />
        )}

        {view === 'dashboard' && (
          <DashboardView
            reports={reports}
            onOpenReport={(r) => {
              setActiveReport(r);
              navigate('report');
            }}
            onNavigate={navigate}
            onStartScan={handleStartScan}
          />
        )}

        {view === 'standards' && <StandardsView />}
      </main>

      <Footer onNavigate={navigate} />

      {/* Accessible Non-Blocking Toast Feedback */}
      {toast && (
        <div
          role="status"
          aria-live="polite"
          className={`fixed bottom-5 right-5 z-50 max-w-sm rounded-xl border px-4 py-3 shadow-lg flex items-center gap-3 text-sm ${
            toast.type === 'success'
              ? 'bg-white border-[#BBF7D0] text-[#14532D]'
              : 'bg-white border-[#FECACA] text-[#991B1B]'
          }`}
        >
          {toast.type === 'success' ? (
            <CheckCircle2 className="w-4 h-4 text-[#166534] shrink-0" aria-hidden="true" />
          ) : (
            <AlertCircle className="w-4 h-4 text-[#B91C1C] shrink-0" aria-hidden="true" />
          )}
          <span className="leading-snug">{toast.message}</span>
          <button
            type="button"
            aria-label="Dismiss notification"
            onClick={() => setToast(null)}
            className="text-[#6B7F75] hover:text-[#13231C] ml-1 shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}
    </div>
  );
}
