import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';

type StartupIntroProps = {
  targetRef: RefObject<HTMLSpanElement | null>;
  onComplete: () => void;
};

type Phase = 'logo' | 'wordmark' | 'dock';

export default function StartupIntro({ targetRef, onComplete }: StartupIntroProps) {
  const [phase, setPhase] = useState<Phase>('logo');
  const [dockTransform, setDockTransform] = useState<{
    dx: number;
    dy: number;
    scale: number;
  } | null>(null);

  const wordmarkRef = useRef<HTMLDivElement>(null);
  const completedRef = useRef(false);

  const finish = () => {
    if (completedRef.current) return;
    completedRef.current = true;
    onComplete();
  };

  useEffect(() => {
    const t1 = window.setTimeout(() => setPhase('wordmark'), 780);
    const t2 = window.setTimeout(() => setPhase('dock'), 1820);
    const t3 = window.setTimeout(finish, 2920);

    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') finish();
    };
    window.addEventListener('keydown', handleKey);

    return () => {
      window.clearTimeout(t1);
      window.clearTimeout(t2);
      window.clearTimeout(t3);
      window.removeEventListener('keydown', handleKey);
    };
  }, []);

  useLayoutEffect(() => {
    if (phase !== 'dock') return;
    const wordmarkEl = wordmarkRef.current;
    const targetEl = targetRef.current;
    if (!wordmarkEl || !targetEl) return;

    const wmRect = wordmarkEl.getBoundingClientRect();
    const targetRect = targetEl.getBoundingClientRect();

    if (wmRect.width > 0 && targetRect.width > 0) {
      const wmCenterX = wmRect.left + wmRect.width / 2;
      const wmCenterY = wmRect.top + wmRect.height / 2;
      const targetCenterX = targetRect.left + targetRect.width / 2;
      const targetCenterY = targetRect.top + targetRect.height / 2;

      const wmFont = parseFloat(window.getComputedStyle(wordmarkEl).fontSize) || 56;
      const targetFont = parseFloat(window.getComputedStyle(targetEl).fontSize) || 40;
      const scale = targetFont / wmFont;

      setDockTransform({
        dx: targetCenterX - wmCenterX,
        dy: targetCenterY - wmCenterY,
        scale,
      });
    }
  }, [phase, targetRef]);

  const dockStyle =
    phase === 'dock' && dockTransform
      ? {
          transform: `translate(calc(-50% + ${dockTransform.dx}px), calc(-50% + ${dockTransform.dy}px)) scale(${dockTransform.scale})`,
        }
      : undefined;

  return (
    <div
      className={`startup-intro phase-${phase}`}
      role="presentation"
      aria-hidden="true"
      onClick={finish}
      data-testid="startup-intro"
      data-phase={phase}
    >
      <div className="startup-backdrop" />

      <div className="startup-stage">
        <div className="startup-logo-badge">
          <span className="startup-logo-glyph">
            J<span>✦</span>
          </span>
        </div>

        <div ref={wordmarkRef} className="startup-wordmark" style={dockStyle}>
          <span className="startup-wordmark-text">JarvisNotes</span>
          <span className="startup-wordmark-spark">✦</span>
        </div>
      </div>
    </div>
  );
}
