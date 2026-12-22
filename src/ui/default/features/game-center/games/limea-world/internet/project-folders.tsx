import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { ArrowLeft, ChevronRight } from 'lucide-react';
import type { Project } from '../../../../../../../shared/games/limea-world/world';
import { useWords } from '../panels';
import { ProjectSheet } from '../proposals';
import './project-folders.css';
import { picture } from '../pack';

const desktopIcon = picture('icons/market.svg');
const projectsIcon = picture('icons/projects-folder.svg');
const folderIcon = picture('icons/project-folder.svg');

export type Directory = null | 'root' | number;
export type FolderEntry = { project: Project; author: string | undefined };

type Props = {
  entries: readonly FolderEntry[];
  day: number;
  directory: 'root' | number;
  navigate: (directory: Directory) => void;
  children: ReactNode;
};

export function ProjectFolders({ entries, day, directory, navigate, children }: Props) {
  const t = useWords();
  const current = entries.find(({ project }) => project.id === directory);
  const content = useRef<HTMLDivElement>(null);
  const previous = useRef(directory);
  useLayoutEffect(() => {
    const folder = content.current?.querySelector<HTMLButtonElement>(
      '[data-project-folder="' + previous.current + '"]',
    );
    if (folder) folder.focus();
    else content.current?.scrollTo(0, 0);
    previous.current = directory;
  }, [directory]);

  return (
    <div className="wn-window" data-net="projects">
      <header className="app-titlebar wn-titlebar">
        <nav className="wn-path" aria-label={t('projects')}>
          <button
            data-files="back"
            aria-label={t('netBack')}
            title={t('netBack')}
            onClick={() => navigate(current ? 'root' : null)}
          >
            <ArrowLeft size={17} />
          </button>
          <button data-files="desktop" onClick={() => navigate(null)}>
            <img src={desktopIcon} width="20" alt="" />
            {t('fileDesktop')}
          </button>
          <ChevronRight size={14} />
          <button data-files="projects" disabled={!current} onClick={() => navigate('root')}>
            <img src={projectsIcon} width={22} height={22} alt="" draggable={false} />
            {t('projects')}
          </button>
          {current && (
            <>
              <ChevronRight size={14} />
              <strong title={current.project.title}>{current.project.title}</strong>
            </>
          )}
        </nav>
        {children}
      </header>
      <div className="wn-surface wn-files" ref={content}>
        {current ? (
          <article className="lw-proposal-detail" data-folder-detail={current.project.id}>
            <ProjectSheet p={current.project} author={current.author} day={day} />
          </article>
        ) : entries.length ? (
          <div className="wn-folders">
            {entries.map(({ project }) => (
              <button
                key={project.id}
                data-project-folder={project.id}
                title={project.title}
                onClick={() => navigate(project.id)}
              >
                <img src={folderIcon} width={76} height={76} alt="" draggable={false} />
                <strong>{project.title}</strong>
                <small>
                  #{project.id} · {t(project.status)}
                </small>
              </button>
            ))}
          </div>
        ) : (
          <div className="wn-folder-empty" data-folder-empty="">
            <img src={projectsIcon} width={84} height={84} alt="" draggable={false} />
            <p>{t('noProjects')}</p>
          </div>
        )}
      </div>
    </div>
  );
}
