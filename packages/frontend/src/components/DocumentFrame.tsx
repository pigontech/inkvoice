import { useEffect, useRef } from "react";
import { DOCUMENT_SANDBOX, fitDocument } from "@/lib/document-frame";

interface Props {
  html: string;
  title: string;
  className?: string;
  style?: React.CSSProperties;
  /** On a phone the frame gets as high as the document, so that only the page scrolls. */
  grow?: boolean;
}

/** Shows an invoice or a quote as it is on paper, and on a phone so that it can be read. */
export function DocumentFrame({ html, title, className, style, grow = false }: Props) {
  const ref = useRef<HTMLIFrameElement>(null);

  useEffect(() => {
    const frame = ref.current;
    if (!frame) return;
    let width = frame.clientWidth;
    const observer = new ResizeObserver(() => {
      if (frame.clientWidth === width) return;
      width = frame.clientWidth;
      fitDocument(frame, grow);
    });
    observer.observe(frame);
    return () => observer.disconnect();
  }, [grow]);

  return (
    <iframe
      ref={ref}
      sandbox={DOCUMENT_SANDBOX}
      srcDoc={html}
      className={className}
      style={style}
      title={title}
      onLoad={(e) => fitDocument(e.currentTarget, grow)}
    />
  );
}
