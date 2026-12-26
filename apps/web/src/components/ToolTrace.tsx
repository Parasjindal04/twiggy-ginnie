'use client';

import { useState } from 'react';
import { ChevronDown, ChevronRight, Wrench, AlertTriangle, CheckCircle2 } from 'lucide-react';
import type { ToolCallTrace } from '@/api';

export function ToolTrace({ toolCalls }: { toolCalls: ToolCallTrace[] }) {
  const [open, setOpen] = useState(false);
  if (toolCalls.length === 0) return null;

  const hasError = toolCalls.some((t) => t.isError);

  return (
    <div className="mt-2 rounded-xl border border-stone-200 bg-stone-50/90 overflow-hidden">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="w-full flex items-center justify-between px-3 py-2 text-xs text-stone-600 hover:bg-stone-100 transition cursor-pointer"
      >
        <span className="flex items-center gap-1.5 font-medium">
          <Wrench className="w-3.5 h-3.5 text-orange-600" />
          {toolCalls.length} MCP tool {toolCalls.length === 1 ? 'call' : 'calls'}
          <span className="text-stone-400 font-normal">
            ({toolCalls.map((t) => t.toolName).join(' → ')})
          </span>
          {hasError && (
            <span className="inline-flex items-center gap-0.5 text-rose-600 font-medium">
              <AlertTriangle className="w-3 h-3" /> guardrail hit
            </span>
          )}
        </span>
        {open ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
      </button>

      {open && (
        <div className="border-t border-stone-200 divide-y divide-stone-200 max-h-80 overflow-y-auto scrollbar-thin">
          {toolCalls.map((tc) => (
            <div key={tc.toolCallId} className="p-2.5 text-[11px] font-mono bg-white/80">
              <div className="flex items-center gap-1.5 mb-1 font-sans font-semibold text-stone-700">
                {tc.isError ? (
                  <AlertTriangle className="w-3.5 h-3.5 text-rose-600" />
                ) : (
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                )}
                <span>{tc.toolName}</span>
                {tc.isError && (
                  <span className="text-[10px] px-1.5 py-0.5 rounded bg-rose-50 text-rose-700 border border-rose-200">
                    blocked
                  </span>
                )}
              </div>
              <div className="text-stone-500 whitespace-pre-wrap break-all">
                <span className="text-stone-400">args: </span>
                {JSON.stringify(tc.args)}
              </div>
              {tc.result !== undefined && (
                <details className="mt-1">
                  <summary className="cursor-pointer text-orange-700 font-sans text-[10px]">
                    View JSON result
                  </summary>
                  <pre className="mt-1 p-2 rounded bg-stone-50 border border-stone-200 overflow-x-auto max-h-48 text-[10px] text-stone-700">
                    {JSON.stringify(tc.result, null, 2)}
                  </pre>
                </details>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
