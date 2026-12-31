import React from 'react';
import { SmoothCorners, type ShadowStrategy } from '@lisse/react';
import { CORNER } from '../constants/designTokens';

/**
 * 大卡片精确曲线唯一入口（Figma 平滑圆角算法，smoothing: 0.6 对齐 iOS 预设）。
 *
 * 约定：
 * - 仅用于独立的大卡片/门面表面（改造报告 §3.5），不要用于 Dialog/Menu/表格滚动容器或表单控件；
 * - radius 传「名义半径」（不乘 CORNER.scale）；
 * - 不要在 style 里额外传 borderRadius（否则 @lisse/react 会跳过清理首帧回退圆角）；
 * - 不要与 .lf-squircle / corner-shape 叠加。
 *
 * 回滚方式：把 SmoothCorners 替换回普通 <div> 并加上 borderRadius: radius 即可全量回退。
 */
export interface SquircleCardProps extends Omit<React.HTMLAttributes<HTMLDivElement>, 'color'> {
  radius?: number;
  lift?: boolean;
  hostStyle?: React.CSSProperties;
  shadowStrategy?: ShadowStrategy;
  'data-tour'?: string;
}

export const SquircleCard: React.FC<SquircleCardProps> = ({
  radius = 16,
  lift = false,
  className,
  style,
  hostStyle,
  shadowStrategy,
  children,
  ...rest
}) => {
  const card = (
    <SmoothCorners
      corners={{ radius, smoothing: CORNER.figmaSmoothing }}
      shadowStrategy={shadowStrategy}
      className={className}
      style={{
        width: '100%',
        height: '100%',
        boxSizing: 'border-box',
        ...style,
      }}
      {...rest}
    >
      {children}
    </SmoothCorners>
  );

  if (!lift) return card;
  return (
    <div
      className="lf-card-lift"
      style={{
        width: '100%',
        height: '100%',
        ...hostStyle,
      }}
    >
      {card}
    </div>
  );
};

export default SquircleCard;
