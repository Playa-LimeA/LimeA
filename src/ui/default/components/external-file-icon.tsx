import { createContext, useContext, useEffect, useState } from 'react';
import { FolderOpen, SquareCode } from 'lucide-react';
import type {
  ExternalFileApplication,
  FileExternalOpenIcons,
} from '../../../shared/contracts/files';

type LoadIcons = () => Promise<FileExternalOpenIcons>;
export const ExternalFileIconLoader = createContext<LoadIcons | undefined>(undefined);

// 菜单和工具栏只在显示时请求，两种应用的图标由桌面端一次返回。
const requests = new WeakMap<LoadIcons, Promise<FileExternalOpenIcons>>();

export function ExternalFileIcon({ application }: { application: ExternalFileApplication }) {
  const load = useContext(ExternalFileIconLoader);
  const [icons, setIcons] = useState<FileExternalOpenIcons>({});
  useEffect(() => {
    if (!load) return;
    let request = requests.get(load);
    if (!request) {
      request = load().catch(() => {
        requests.delete(load);
        return {};
      });
      requests.set(load, request);
    }
    let active = true;
    void request.then((result) => {
      if (active) setIcons(result);
    });
    return () => {
      active = false;
    };
  }, [load]);

  const icon = icons[application];
  const Fallback = application === 'vscode' ? SquareCode : FolderOpen;
  return icon ? (
    <img src={icon} alt="" className="size-icon-sm object-contain" />
  ) : (
    <Fallback aria-hidden="true" className="size-icon-sm" />
  );
}
