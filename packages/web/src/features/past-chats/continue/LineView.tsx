import { Link } from 'react-router';
import type { Line } from './continue-text';

/** One line of the dialog's copy: plain text, host paths in monospace, links inside the app. */
export function LineView({ line }: { line: string | Line }) {
  if (typeof line === 'string') return <>{line}</>;
  return (
    <>
      {line.map((segment, index) =>
        typeof segment === 'string' ? (
          segment
        ) : 'path' in segment ? (
          <span key={index} className="font-mono [overflow-wrap:anywhere]">
            {segment.path}
          </span>
        ) : (
          <Link
            key={index}
            to={segment.link}
            className="text-fg underline-offset-2 hover:underline"
          >
            {segment.text}
          </Link>
        ),
      )}
    </>
  );
}
