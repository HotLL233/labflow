import React from 'react';
import { Typography, Avatar, Box, useMediaQuery, useTheme } from '@mui/material';
import ReceiptLongIcon from '@mui/icons-material/ReceiptLong';
import { BUSINESS_COLORS, FONT } from '../constants/designTokens';
import SvgSquircleCard from './SvgSquircleCard';
import { NEUTRAL_CARD_BORDER_ACCENT } from '../utils/squirclePath';

interface RecordsCardProps { pendingCount: number; onClick: () => void; themeColor?: string; }

const RecordsCard: React.FC<RecordsCardProps> = ({ pendingCount, onClick, themeColor = BUSINESS_COLORS.analysis.main }) => {
  const theme = useTheme(); const isMobile = useMediaQuery(theme.breakpoints.down('sm'));
  return (
    <SvgSquircleCard
      radius={12}
      lift
      background="linear-gradient(145deg,#ffffff,#f5f5f5)"
      accentColor={NEUTRAL_CARD_BORDER_ACCENT}
      focusColor={themeColor}
      contentPadding={isMobile ? 13 : 25}
      contentAlign="center"
      shadowRest="drop-shadow(0 4px 20px rgba(0, 0, 0, 0.07))"
      shadowHover="drop-shadow(0 10px 26px rgba(0, 0, 0, 0.12))"
      style={{ minWidth: 0 }}
      onClick={onClick}
      role="button"
      tabIndex={0}
      onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onClick(); } }}
    >
      {Number(pendingCount) > 0 && (
        <Box sx={{ position: 'absolute', top: 8, right: 8, minWidth: 24, height: 24, borderRadius: '50%', bgcolor: '#f57f17', color: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: FONT.sm, fontWeight: 700, zIndex: 1 }}>{pendingCount}</Box>
      )}
      <Avatar sx={{ width: isMobile ? 32 : 64, height: isMobile ? 32 : 64, mx: 'auto', mb: isMobile ? 1 : 2, bgcolor: `${themeColor}18` }}>
        <ReceiptLongIcon sx={{ fontSize: isMobile ? 20 : 36, color: themeColor }} />
      </Avatar>
      <Typography variant={isMobile ? 'caption' : 'h6'} fontWeight={700} sx={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', mb: isMobile ? 0.5 : 1.5, lineHeight: 1.3 }}>
        研发送样记录
      </Typography>
    </SvgSquircleCard>
  );
};
export default RecordsCard;
