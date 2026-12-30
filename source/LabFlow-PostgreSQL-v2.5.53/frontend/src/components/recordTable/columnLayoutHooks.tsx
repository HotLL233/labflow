import React, { useCallback, useEffect, useState } from 'react';
import { Box, Button, Divider, ListItemIcon, ListItemText, Menu, MenuItem, Typography } from '@mui/material';
import { actionColorSx, type ActionColorPalette, type ActionColorState } from '../../utils/recordTableStyle';

/**
 * v2.3.20 记录表列宽交互。
 *
 * 列宽来源按优先级排列：
 *   ④ 本机覆盖（localStorage，用户拖拽产生）
 *   ③ 管理员配置（数据表 width + width_mode）
 *   ② 内容测量
 *   ① 系统默认上下限
 * 本文件只负责 ④ 与本机交互，②③ 由 utils/recordTableLayout.ts 计算。
 */

/**
 * 容器宽度测量：列宽引擎与操作列档位都依赖它。
 *
 * v2.3.20 修复：必须使用 callback ref。页面在加载态会提前 return（表格尚未渲染），
 * 若在 `useEffect(..., [])` 中读取 `ref.current`，首次必然为 null 且之后不会再绑定，
 * 导致宽度恒为 0 —— 引擎会退回「按自然宽比例」分配，把短列压到 20~30px、表头逐字竖排。
 */
export function useContainerWidth<T extends HTMLElement>() {
  const [element, setElement] = useState<T | null>(null);
  const [width, setWidth] = useState(0);

  const ref = useCallback((node: T | null) => {
    setElement(node);
  }, []);

  useEffect(() => {
    if (!element) return undefined;
    const update = () => setWidth(element.clientWidth || 0);
    update();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', update);
      return () => window.removeEventListener('resize', update);
    }
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, [element]);

  return { ref, width };
}

/** 本机列宽覆盖。只存本机，换设备或清缓存即失效。 */
export function useColumnWidthOverrides(storageKey: string) {
  const layoutVersion = 'v2';
  const key = `labflow.record-col-widths:${layoutVersion}:${storageKey}`;
  const [overrides, setOverrides] = useState<Record<string, number>>(() => {
    if (!storageKey) return {};
    try {
      const raw = JSON.parse(localStorage.getItem(key) || '{}');
      if (!raw || typeof raw !== 'object') return {};
      return Object.fromEntries(
        Object.entries(raw as Record<string, unknown>).reduce<Array<[string, number]>>((items, [name, value]) => {
          const numeric = Number(value);
          if (Number.isFinite(numeric) && numeric > 0) {
            items.push([name, Math.min(500, Math.max(42, numeric))]);
          }
          return items;
        }, []),
      );
    } catch {
      return {};
    }
  });

  const persist = useCallback(
    (next: Record<string, number>) => {
      setOverrides(next);
      try {
        if (Object.keys(next).length === 0) localStorage.removeItem(key);
        else localStorage.setItem(key, JSON.stringify(next));
      } catch {
        // 本机存储不可用时只影响记忆，不影响本次会话。
      }
    },
    [key],
  );

  const overrideCount = Object.keys(overrides).length;

  return {
    overrides,
    overrideCount,
    setWidth: (columnKey: string, width: number) =>
      persist({ ...overrides, [columnKey]: Math.min(500, Math.max(42, Math.round(width))) }),
    resetColumn: (columnKey: string) => {
      const next = { ...overrides };
      delete next[columnKey];
      persist(next);
    },
    resetAll: () => persist({}),
  };
}

/**
 * 列宽拖拽手柄：放在表头单元格右边缘。
 * 双击恢复该列默认宽度（清掉本机覆盖）。
 */
export const ColumnResizeHandle: React.FC<{
  currentWidth: number;
  onResize: (width: number) => void;
  onReset: () => void;
}> = ({ currentWidth, onResize, onReset }) => {
  const [dragging, setDragging] = useState(false);

  const handlePointerDown = (event: React.PointerEvent<HTMLSpanElement>) => {
    event.preventDefault();
    event.stopPropagation();
    const startX = event.clientX;
    const startWidth = currentWidth;
    let rafId: number | null = null;
    let latestWidth = startWidth;
    setDragging(true);

    const handleMove = (moveEvent: PointerEvent) => {
      const delta = moveEvent.clientX - startX;
      latestWidth = Math.max(32, startWidth + delta);
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        onResize(latestWidth);
      });
    };
    const handleUp = () => {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
        onResize(latestWidth);
      }
      setDragging(false);
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleUp);
    };
    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleUp);
  };

  return (
    <Box
      component="span"
      role="separator"
      aria-label="拖动调整列宽，双击恢复默认"
      onPointerDown={handlePointerDown}
      onDoubleClick={event => {
        event.stopPropagation();
        onReset();
      }}
      sx={{
        position: 'absolute',
        top: 0,
        right: -4,
        bottom: 0,
        width: 8,
        cursor: 'col-resize',
        userSelect: 'none',
        zIndex: 4,
        bgcolor: dragging ? 'primary.main' : 'transparent',
        '&:hover': { bgcolor: 'primary.light' },
      }}
    />
  );
};

export interface RowActionItem {
  key: string;
  label: string;
  icon?: React.ReactNode;
  onClick: () => void;
  /** 不满足条件时置灰并给出原因，避免按钮直接消失让人困惑 */
  disabledReason?: string;
  tone?: 'primary' | 'success' | 'warning' | 'error';
  state?: ActionColorState;
  /** 可选第二行副文本（如录入人姓名、部分录入进度），在按钮内分为两行展示 */
  subLabel?: string;
  /** 分层展示：primary 为高频正向操作（auto 模式始终外露），secondary 为低频纠错操作（默认收进「更多 ▾」）。 */
  tier?: 'primary' | 'secondary';
}

/**
 * 操作列：主操作 + 「更多 ▾」收纳。
 * 权限与状态判断完全由调用方决定，本组件只负责展示与收纳。
 */
export const RowActionsMenu: React.FC<{
  items: RowActionItem[];
  /** 始终显示的主操作（如「取样」「完成检测」「已录入」） */
  primary?: React.ReactNode;
  /** 是否收纳：true 时其余动作全部进入菜单 */
  collapsed?: boolean;
  /** 未收纳时最多内联显示的动作数量 */
  maxInline?: number;
  fontSize?: number;
  keepDisabledInline?: boolean;
  actionColors?: ActionColorPalette;
  /** 桌面表格纵向叠放，避免窄列按钮横向挤压重叠。 */
  vertical?: boolean;
  /** 传入后按 primary/secondary 分层展示。 */
  actionDisplay?: 'auto' | 'full' | 'collapsed';
}> = ({ items, primary, collapsed = true, maxInline = 2, fontSize, keepDisabledInline = false, actionColors = {}, vertical = false, actionDisplay }) => {
  const [anchor, setAnchor] = useState<null | HTMLElement>(null);
  const available = keepDisabledInline ? items : items.filter(item => !item.disabledReason);
  const hasTier = items.some(item => item.tier !== undefined);
  let inline: RowActionItem[];
  if (actionDisplay !== undefined || hasTier) {
    const mode = actionDisplay ?? (collapsed ? 'collapsed' : 'auto');
    const primaryItems = available.filter(item => (item.tier ?? 'primary') === 'primary');
    const secondaryItems = available.filter(item => item.tier === 'secondary');
    if (mode === 'full') {
      inline = [...primaryItems, ...secondaryItems];
    } else if (mode === 'collapsed') {
      inline = available.length <= 2
        ? available
        : (primaryItems.length > 0 ? primaryItems.slice(0, 1) : available.slice(0, 1));
    } else {
      // auto: 按钮总数 <= 3 直接全部外露，避免「更多 ▾」里只藏一个按钮
      inline = available.length <= 3 ? available : primaryItems;
    }
  } else {
    inline = collapsed ? [] : available.slice(0, maxInline);
  }
  let inlineKeys = new Set(inline.map(item => item.key));
  let menuItems = items.filter(item => !inlineKeys.has(item.key));
  if (menuItems.length === 1) {
    inline = [...inline, ...menuItems];
    menuItems = [];
  }

  if (!primary && items.length === 0) return <Typography variant="caption" color="text.disabled">-</Typography>;

  return (
    <Box sx={vertical ? {
      display: 'flex',
      flexDirection: 'column',
      alignItems: 'stretch',
      gap: 0.45,
      width: '100%',
      minWidth: 0,
    } : { display: 'inline-flex', alignItems: 'center', gap: 0.5, flexWrap: 'wrap', justifyContent: 'center' }}>
      {primary}
      {inline.map(item => (
        <Button
          key={item.key}
          variant={item.tone === 'primary' ? 'contained' : 'outlined'}
          color={item.tone || 'inherit'}
          disabled={Boolean(item.disabledReason)}
          title={item.subLabel ? `${item.label} · ${item.subLabel}` : item.label}
          onClick={event => {
            event.stopPropagation();
            item.onClick();
          }}
          sx={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 0.4,
            px: vertical ? 0.25 : 0.5,
            py: 0.2,
            fontSize: fontSize ?? '0.72rem',
            lineHeight: 1.15,
            border: '1px solid',
            borderColor: item.tone ? `${item.tone}.light` : '#b8c2cc',
            borderRadius: '6px',
            cursor: 'pointer',
            bgcolor: item.tone === 'primary' ? 'primary.main' : '#fff',
            boxSizing: 'border-box',
            ...(vertical ? {
              width: '100%',
              maxWidth: '100%',
              height: 'auto',
              minHeight: 24,
              whiteSpace: 'normal',
              wordBreak: 'keep-all',
              overflowWrap: 'anywhere',
              overflow: 'hidden',
              textAlign: 'center',
            } : {
              whiteSpace: 'normal',
              minHeight: { xs: 36, lg: 26 },
            }),
            minWidth: 0,
            textTransform: 'none',
            '&:hover': { bgcolor: item.tone === 'primary' ? 'primary.dark' : 'action.hover' },
            ...actionColorSx(actionColors, item.key, item.state ?? (item.disabledReason ? 'disabled' : 'idle')),
          }}
        >
          {item.icon}
          {item.subLabel ? (
            <Box
              component="span"
              sx={{
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                lineHeight: 1.15,
                minWidth: 0,
                maxWidth: '100%',
              }}
            >
              <Box component="span" sx={{ whiteSpace: vertical ? 'normal' : 'nowrap', overflowWrap: 'anywhere', textAlign: 'center' }}>{item.label}</Box>
              <Box
                component="span"
                sx={{
                  fontSize: '0.9em',
                  opacity: 0.9,
                  maxWidth: '100%',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
              >
                {item.subLabel}
              </Box>
            </Box>
          ) : item.label}
        </Button>
      ))}
      {menuItems.length > 0 && (
        <>
          <Button
            onClick={event => {
              event.stopPropagation();
              setAnchor(event.currentTarget as HTMLElement);
            }}
            sx={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 0.4,
              px: vertical ? 0.25 : 0.5,
              py: vertical ? 0.15 : 0.2,
              fontSize: vertical ? Math.max(11, (fontSize ?? 12) - 1) : (fontSize ?? '0.72rem'),
              lineHeight: 1.15,
              border: vertical ? '1px solid #cfd8dc' : '1px solid #b8c2cc',
              color: vertical ? 'text.secondary' : undefined,
              borderRadius: '6px',
              cursor: 'pointer',
              bgcolor: '#fff',
              boxSizing: 'border-box',
              ...(vertical ? {
                width: '100%',
                maxWidth: '100%',
                height: 'auto',
                minHeight: 22,
                whiteSpace: 'normal',
                overflow: 'hidden',
              } : {
                whiteSpace: 'normal',
                minHeight: { xs: 36, lg: 26 },
              }),
              minWidth: 0,
              textTransform: 'none',
              '&:hover': { bgcolor: 'action.hover' },
              ...actionColorSx(actionColors, 'more'),
            }}
          >
            更多 ▾
          </Button>
          <Menu anchorEl={anchor} open={Boolean(anchor)} onClose={() => setAnchor(null)} onClick={event => event.stopPropagation()} PaperProps={{ sx: { borderRadius: '10px' } }} sx={fontSize ? { '& .MuiListItemText-root .MuiTypography-root': { fontSize } } : undefined}>
            {menuItems.map((item, index) => (
              <MenuItem
                key={item.key}
                dense
                disabled={Boolean(item.disabledReason)}
                sx={actionColorSx(actionColors, item.key, item.state ?? (item.disabledReason ? 'disabled' : 'idle'))}
                onClick={() => {
                  setAnchor(null);
                  item.onClick();
                }}
              >
                {item.icon && <ListItemIcon sx={{ minWidth: 26 }}>{item.icon}</ListItemIcon>}
                <ListItemText primary={item.subLabel ? `${item.label} · ${item.subLabel}` : item.label} secondary={item.disabledReason || undefined} />
                {index === 0 && menuItems.length > 3 && <Divider />}
              </MenuItem>
            ))}
          </Menu>
        </>
      )}
    </Box>
  );
};
