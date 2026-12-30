/** 手机操作统一触控尺寸；同一行按钮等宽均匀排布。 */
export const mobileActionButtonSx = {
  minHeight: 36,
  flex: '1 1 0',
  minWidth: 72,
  width: 'auto',
  boxSizing: 'border-box',
  px: 1,
  py: 0.5,
  fontSize: '0.8rem',
  lineHeight: 1.25,
  borderRadius: '8px',
  boxShadow: 'none',
  whiteSpace: 'normal',
  '& .MuiButton-startIcon': { ml: 0, mr: 0.5 },
  '& .MuiSvgIcon-root': { fontSize: 18 },
} as const;

export const mobileRecordActionsSx = {
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'stretch',
  justifyContent: 'stretch',
  gap: 0.75,
  width: '100%',
  minWidth: 0,
  '& .MuiButton-root': mobileActionButtonSx,
} as const;
