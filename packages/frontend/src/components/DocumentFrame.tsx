import { useEffect, useRef } from "react";
import { DOCUMENT_SANDBOX, fitDocument } from "@/lib/document-frame";

interface Props {
  html: string;
  title: string;
  className?: string;
  /** The frame gets as high as the document, so that only the page scrolls. */
  grow?: boolean;
}

/** Shows an invoice or a quote as it is on paper, and on a phone so that it can be read. */
export function DocumentFrame({ html, title, className, grow = false }: Props) {
  const ref = useRef<HTMLIFrameElement>(null);

  useEffect(() => {
    const frame = ref.current;
    if (!frame) return;
    let width = frame.clientWidth;
    let windowWidth = window.innerWidth;
    const observer = new ResizeObserver(() => {
      // Only a scrollbar of the page went. Another fit could bring it back, and so on.
      const wider = frame.clientWidth > width && window.innerWidth === windowWidth;
      if (frame.clientWidth === width || (grow && wider)) return;
      width = frame.clientWidth;
      windowWidth = window.innerWidth;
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
      title={title}
      onLoad={(e) => {
        const frame = e.currentTarget;
        const fit = () => fitDocument(frame, grow);
        fit();
        // A font can arrive after the load event, in Safari even one that is in the
        // document, and with it the lines break elsewhere.
        frame.contentDocument?.fonts.ready.then(fit);
      }}
    />
  );
}
