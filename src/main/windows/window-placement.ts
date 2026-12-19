export interface WindowBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface SavedWindowState {
  version: 1;
  bounds: WindowBounds;
  isMaximized: boolean;
}

export interface WindowPlacement {
  bounds: WindowBounds;
  minWidth: number;
  minHeight: number;
  isMaximized: boolean;
}

function intersectionArea(left: WindowBounds, right: WindowBounds): number {
  return (
    Math.max(0, Math.min(left.x + left.width, right.x + right.width) - Math.max(left.x, right.x)) *
    Math.max(0, Math.min(left.y + left.height, right.y + right.height) - Math.max(left.y, right.y))
  );
}

export function resolveWindowPlacement(
  saved: SavedWindowState | undefined,
  workAreas: WindowBounds[],
  primaryWorkArea: WindowBounds,
  plugin?: { width: number; height: number; resizable: boolean },
): WindowPlacement {
  let workArea = primaryWorkArea;
  let visibleArea = 0;
  if (saved) {
    for (const candidate of workAreas) {
      const area = intersectionArea(saved.bounds, candidate);
      if (area > visibleArea) {
        visibleArea = area;
        workArea = candidate;
      }
    }
  }

  // Electron 提供的工作区已使用设备无关像素；只在首次启动使用比例与留边。
  const margin = saved ? 0 : 16;
  const availableWidth = Math.max(1, Math.floor(workArea.width - margin * 2));
  const availableHeight = Math.max(1, Math.floor(workArea.height - margin * 2));
  const minWidth = Math.min(plugin ? 320 : 840, Math.max(1, Math.floor(workArea.width - 32)));
  const minHeight = Math.min(plugin ? 240 : 560, Math.max(1, Math.floor(workArea.height - 32)));
  const width = Math.round(
    Math.min(
      availableWidth,
      Math.max(
        minWidth,
        saved && plugin?.resizable !== false
          ? saved.bounds.width
          : (plugin?.width ?? Math.min(2000, workArea.width * 0.88)),
      ),
    ),
  );
  const height = Math.round(
    Math.min(
      availableHeight,
      Math.max(
        minHeight,
        saved && plugin?.resizable !== false
          ? saved.bounds.height
          : (plugin?.height ?? Math.min(1200, workArea.height * 0.9)),
      ),
    ),
  );
  const center = !saved || visibleArea === 0;
  const x = center
    ? workArea.x + (workArea.width - width) / 2
    : Math.min(workArea.x + workArea.width - width, Math.max(workArea.x, saved.bounds.x));
  const y = center
    ? workArea.y + (workArea.height - height) / 2
    : Math.min(workArea.y + workArea.height - height, Math.max(workArea.y, saved.bounds.y));

  return {
    bounds: { x: Math.round(x), y: Math.round(y), width, height },
    minWidth,
    minHeight,
    isMaximized: plugin?.resizable === false ? false : (saved?.isMaximized ?? false),
  };
}
