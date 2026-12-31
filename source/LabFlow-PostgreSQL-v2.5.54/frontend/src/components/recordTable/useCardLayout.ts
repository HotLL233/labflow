import { useEffect, useMemo } from 'react';
import { useMediaQuery } from '@mui/material';
import {
  VERY_NARROW_QUERY, detectMobileDevice, resolveCardLayout,
  type RecordTableStyleSpec,
} from '../../utils/recordTableStyle';

/**
 * v2.3.34 记录页布局判定。
 *
 * `auto` 模式下以**设备类型**为主，而不是视口宽度：
 * - 移动设备 → 卡片布局；
 * - 桌面设备 → 表格布局。手机浏览器开启「桌面网站」后上报的是桌面 UA，
 *   因此会按桌面处理，看到与 PC 一致的表格。
 *
 * 只有视口极窄（< 768px）时才兜底回落到卡片，避免桌面端把窗口拖得很窄时
 * 把十几列硬塞进不可读的宽度。
 */
export function useVeryNarrowViewport(): boolean {
  return useMediaQuery(VERY_NARROW_QUERY);
}

/**
 * 保留导出以兼容既有调用方；不再动态篡改 `<meta name="viewport">`。
 * 真机切换 `width=980` 后再改回 `device-width` 时浏览器不会重置缩放与布局视口，
 * 会导致顶栏、筛选栏、卡片全部缩成 0.4x 桌面蚂蚁视图且 1px 细边框消失。
 * 强制表格模式改为仅对 `<Table>` 本体使用 CSS `zoom`（`compactTableScale`）缩放。
 */
export function useDesktopTableViewport(_enabled: boolean): void {
  // no-op: keep <meta name="viewport" content="width=device-width, initial-scale=1.0"> intact
}

export function useCardLayout(spec: RecordTableStyleSpec): boolean {
  const veryNarrow = useVeryNarrowViewport();
  const mobileDevice = useMemo(detectMobileDevice, []);
  return resolveCardLayout(spec.layout.mode, mobileDevice, veryNarrow);
}

export default useCardLayout;
