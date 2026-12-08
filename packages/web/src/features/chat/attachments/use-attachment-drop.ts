import { useRef, useState, type DragEvent } from 'react';
import { droppedFiles, type ChatAttachments } from './use-attachments';

const carriesFiles = (event: DragEvent) => event.dataTransfer.types.includes('Files');

/**
 * The whole chat pane takes dropped files when its composer can attach them
 * (C27). Only drags that carry files are taken, so text and tab drags keep
 * their own meaning. Enter and leave fire for every child, so a depth count
 * says when the drag has really left the pane.
 */
export function useAttachmentDrop(attachments: ChatAttachments, active: boolean) {
  const [dragging, setDragging] = useState(false);
  const depth = useRef(0);
  const on = active && attachments.enabled;
  const reset = () => {
    depth.current = 0;
    setDragging(false);
  };
  const props = on
    ? {
        onDragEnter: (event: DragEvent) => {
          if (!carriesFiles(event)) return;
          event.preventDefault();
          depth.current += 1;
          setDragging(true);
        },
        onDragOver: (event: DragEvent) => {
          if (!carriesFiles(event)) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = attachments.attaching > 0 ? 'none' : 'copy';
        },
        onDragLeave: (event: DragEvent) => {
          if (!carriesFiles(event)) return;
          depth.current = Math.max(0, depth.current - 1);
          if (depth.current === 0) setDragging(false);
        },
        onDrop: (event: DragEvent) => {
          if (!carriesFiles(event)) return;
          event.preventDefault();
          reset();
          void attachments.attach(droppedFiles(event.dataTransfer));
        },
      }
    : {};
  return { dragging: on && dragging, props };
}
