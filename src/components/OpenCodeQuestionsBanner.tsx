import { useMemo, useState } from 'react';
import { HelpCircle, Send, X } from 'lucide-react';
import type { OpenCodeQuestionRequest } from '../services/aiService';

interface Props {
  questions: OpenCodeQuestionRequest[];
  onReply: (id: string, answers: string[][]) => void | Promise<void>;
  onReject: (id: string) => void | Promise<void>;
  compact?: boolean;
}

export function OpenCodeQuestionsBanner({ questions, onReply, onReject, compact = false }: Props) {
  const pending = useMemo(() => questions.filter((q) => q.status === 'pending'), [questions]);
  const [draft, setDraft] = useState<Record<string, { selected: Record<number, string[]>; custom: Record<number, string> }>>({});
  const [busyId, setBusyId] = useState<string | null>(null);

  const getState = (q: OpenCodeQuestionRequest) =>
    draft[q.id] || { selected: {}, custom: {} };

  const toggleOption = (q: OpenCodeQuestionRequest, qi: number, label: string, multiple?: boolean) => {
    setDraft((prev) => {
      const cur = prev[q.id] || { selected: {}, custom: {} };
      const prevSel = cur.selected[qi] || [];
      const nextSel = multiple
        ? prevSel.includes(label) ? prevSel.filter((x) => x !== label) : [...prevSel, label]
        : [label];
      return { ...prev, [q.id]: { ...cur, selected: { ...cur.selected, [qi]: nextSel } } };
    });
  };

  const setCustom = (q: OpenCodeQuestionRequest, qi: number, value: string) => {
    setDraft((prev) => {
      const cur = prev[q.id] || { selected: {}, custom: {} };
      return { ...prev, [q.id]: { ...cur, custom: { ...cur.custom, [qi]: value } } };
    });
  };

  const submit = async (q: OpenCodeQuestionRequest) => {
    const st = getState(q);
    const answers = (q.questions || []).map((item, qi) => {
      const selected = st.selected[qi] || [];
      const custom = (st.custom[qi] || '').trim();
      if (item.custom !== false && custom) return [...selected, custom];
      return selected;
    });
    // ensure at least something for each question (allow empty only if truly none)
    setBusyId(q.id);
    try {
      await onReply(q.id, answers);
    } finally {
      setBusyId(null);
    }
  };

  if (pending.length === 0) return null;

  return (
    <div className={`border transition-colors px-3 py-2 space-y-2 ${compact ? 'border-x-0 border-t-0 rounded-none' : 'rounded-xl'} border-sky-400/70 dark:border-sky-500/50 bg-sky-50/90 dark:bg-sky-950/30 shadow-sm`}>
      <div className="flex items-center justify-between gap-2 text-xs">
        <div className="flex items-center gap-2 min-w-0">
          <HelpCircle className="w-4 h-4 text-sky-600 dark:text-sky-400 animate-pulse shrink-0" />
          <span className="font-bold text-slate-900 dark:text-slate-100">سؤال من OpenCode</span>
          <span className="text-[11px] font-semibold text-sky-700 dark:text-sky-300 tabular-nums">{pending.length} بانتظار ردك</span>
        </div>
      </div>

      <div className="space-y-3 max-h-72 overflow-y-auto">
        {pending.map((q) => {
          const st = getState(q);
          return (
            <div key={q.id} className="rounded-lg border border-sky-200/80 dark:border-sky-500/25 bg-white/70 dark:bg-slate-900/40 p-2.5 space-y-2">
              {(q.questions || []).map((item, qi) => {
                const selected = st.selected[qi] || [];
                return (
                  <div key={qi} className="space-y-1.5">
                    {item.header && <div className="text-[10px] font-bold uppercase tracking-wide text-sky-700 dark:text-sky-300">{item.header}</div>}
                    <div className="text-sm font-medium text-slate-900 dark:text-slate-100 whitespace-pre-wrap">{item.question}</div>
                    <div className="flex flex-wrap gap-1.5">
                      {(item.options || []).map((opt) => {
                        const active = selected.includes(opt.label);
                        return (
                          <button
                            key={opt.label}
                            type="button"
                            onClick={() => toggleOption(q, qi, opt.label, item.multiple)}
                            className={`px-2 py-1 rounded-md border text-[11px] text-right transition-colors cursor-pointer ${active ? 'bg-sky-600 text-white border-sky-600' : 'bg-white dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:border-sky-400'}`}
                            title={opt.description || opt.label}
                          >
                            <span className="font-medium">{opt.label}</span>
                          </button>
                        );
                      })}
                    </div>
                    {item.custom !== false && (
                      <input
                        value={st.custom[qi] || ''}
                        onChange={(e) => setCustom(q, qi, e.target.value)}
                        placeholder="أو اكتب إجابة مخصصة..."
                        className="w-full h-8 px-2 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs text-slate-800 dark:text-slate-100 outline-none focus:border-sky-500"
                        dir="auto"
                      />
                    )}
                  </div>
                );
              })}
              <div className="flex items-center justify-end gap-1.5 pt-1 border-t border-sky-100 dark:border-sky-500/15">
                <button
                  type="button"
                  onClick={() => void onReject(q.id)}
                  disabled={busyId === q.id}
                  className="h-7 px-2 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-[11px] text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-700 cursor-pointer disabled:opacity-50 inline-flex items-center gap-1"
                >
                  <X className="w-3 h-3" />
                  رفض
                </button>
                <button
                  type="button"
                  onClick={() => void submit(q)}
                  disabled={busyId === q.id}
                  className="h-7 px-2.5 rounded-md bg-sky-600 hover:bg-sky-500 text-white text-[11px] font-semibold cursor-pointer disabled:opacity-50 inline-flex items-center gap-1"
                >
                  <Send className="w-3 h-3" />
                  إرسال الرد
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
