import './project-folder.css';
import type { Project } from '@puddle/shared';
import { projectAbbrev } from '../../lib/project-abbrev';
import {
  appearanceColourClass,
  appearanceColourStyle,
} from '../../lib/appearance/appearance-colours';
import { cn } from '../../lib/utils';

export function ProjectFolder({ project }: { project: Project }) {
  return (
    <span
      aria-hidden
      className={cn('desk-folder', appearanceColourClass(project.colour) || 'text-accent')}
      style={appearanceColourStyle(project.colour)}
    >
      <span>{projectAbbrev(project)}</span>
    </span>
  );
}
