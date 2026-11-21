import { useState } from 'react';
import { Download } from 'lucide-react';
import { useAppStore } from '@/store/app-store';
import { recordingName } from '@/lib/recorder';
import { exportWav, songBars, useExport } from '@/lib/export/export-wav';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import { cn } from '@/lib/utils';

const PHASES = {
  loading: 'Loading sounds',
  rendering: 'Rendering',
} as const;

/** Renders the song to a WAV file offline (no glitches, faster than playing). */
export function ExportButton() {
  const progress = useExport((state) => state.progress);
  const error = useExport((state) => state.error);
  const length = useAppStore((state) => songBars(state.song.nodes));
  const [typed, setTyped] = useState<number | null>(null);
  const bars = typed ?? length;
  const busy = progress !== null;

  const onExport = () => {
    exportWav({ bars }).then(
      (wav) => {
        const link = document.createElement('a');
        link.href = URL.createObjectURL(wav);
        link.download = recordingName(useAppStore.getState().name);
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
      },
      () => undefined, // shown from the store
    );
  };

  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label="Export to WAV"
          title="Export the song to a WAV file"
          className={cn(
            'nodrag flex h-9 cursor-pointer items-center rounded-md px-2 text-xs transition-colors focus-visible:outline-2 focus-visible:outline-ring',
            busy
              ? 'text-foreground'
              : 'text-muted-foreground hover:bg-accent hover:text-foreground',
          )}
        >
          <Download
            className={cn('size-4', busy && 'animate-pulse')}
            aria-hidden="true"
          />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-64 space-y-3 text-sm">
        <p className="text-muted-foreground">
          The song from its first bar, rendered without playing it: no glitches,
          however heavy it is.
        </p>
        <label className="flex items-center justify-between gap-2">
          Bars
          <input
            type="number"
            aria-label="Bars to export"
            min={1}
            max={2000}
            value={bars}
            disabled={busy}
            onChange={(event) => {
              const value = event.target.valueAsNumber;
              setTyped(
                Number.isFinite(value)
                  ? Math.min(2000, Math.max(1, Math.round(value)))
                  : null,
              );
            }}
            className="w-20 rounded-md border border-border bg-transparent px-2 py-1 text-right font-mono tabular-nums outline-none focus-visible:outline-2 focus-visible:outline-ring"
          />
        </label>
        <button
          type="button"
          disabled={busy}
          onClick={onExport}
          className="w-full cursor-pointer rounded-md bg-primary px-3 py-1.5 text-primary-foreground transition-opacity disabled:cursor-default disabled:opacity-60"
        >
          {progress
            ? `${PHASES[progress.phase]} ${Math.round(progress.done * 100)}%`
            : 'Export WAV'}
        </button>
        {error && !busy && (
          <p role="alert" className="text-destructive">
            Export failed: {error}
          </p>
        )}
      </PopoverContent>
    </Popover>
  );
}
