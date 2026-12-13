import { useEffect, useMemo, useRef } from 'react';
import { renderRichMathHtml, typesetMathJax } from '../lib/mathParser';

interface MathContentProps {
  source: string;
  className?: string;
}

export function MathContent({ source, className = '' }: MathContentProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const html = useMemo(() => renderRichMathHtml(source), [source]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    el.innerHTML = html;
    typesetMathJax(el);
  }, [html]);

  return (
    <div
      ref={containerRef}
      className={`whitespace-pre-line leading-relaxed ${className}`}
    />
  );
}
