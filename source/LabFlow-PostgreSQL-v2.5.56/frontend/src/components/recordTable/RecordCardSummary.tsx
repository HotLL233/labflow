import type { ReactNode } from 'react';
import { Box, Typography } from '@mui/material';
import { cardFieldSx, cardSummaryGroups, DEFAULT_RECORD_TABLE_STYLE, type CardLevelStyle } from '../../utils/recordTableStyle';

export interface RecordCardSummaryField {
  key: string;
  label: string;
  value: ReactNode;
  fullWidth?: boolean;
}

/** 调用页只传允许展示的字段；摘要不改变字段可见性和操作权限。 */
export default function RecordCardSummary({ card, fields, defaultRows, auxFontSize }: {
  card: CardLevelStyle;
  fields: RecordCardSummaryField[];
  defaultRows: string[][];
  auxFontSize?: number;
}) {
  const available = new Map(fields.filter(field => field.value != null && field.value !== false
    && !(typeof field.value === 'string' && !field.value.trim())).map(field => [field.key, field]));
  const fieldSx = cardFieldSx({ ...DEFAULT_RECORD_TABLE_STYLE, card });
  return <Box sx={{ display: 'grid', gap: 0.5, py: 0.4, minWidth: 0 }}>
    {cardSummaryGroups(card, defaultRows).map((keys, index) => {
      const row = keys.map(key => available.get(key)).filter((field): field is RecordCardSummaryField => Boolean(field));
      if (!row.length) return null;
      const regularCount = row.filter(field => !field.fullWidth).length;
      const columns = Math.min(Math.max(regularCount, 1), 2);
      const lastRegularIndex = row.reduce((acc, field, idx) => (!field.fullWidth ? idx : acc), -1);
      const orphanLast = regularCount > 1 && regularCount % 2 === 1;
      return <Box key={index} data-summary-row={index + 1} sx={{
        display: 'grid',
        alignItems: 'stretch',
        gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
        gap: 0.5,
        minWidth: 0,
      }}>
        {row.map((field, fieldIndex) => <Typography component="span" variant="body2" key={field.key} sx={{
          ...fieldSx,
          display: 'block',
          borderRadius: '6px',
          boxSizing: 'border-box',
          px: 0.7,
          py: 0.38,
          minWidth: 0,
          maxWidth: '100%',
          whiteSpace: 'normal',
          overflowWrap: 'anywhere',
          wordBreak: 'break-word',
          lineHeight: 1.38,
          bgcolor: field.fullWidth ? '#f8fafc' : (card.fieldBgColor || '#fff'),
          ...(field.fullWidth ? {
            gridColumn: '1 / -1',
            borderColor: card.fieldBorderWidth > 0 ? '#e2e8f0' : card.fieldBorderColor,
          } : orphanLast && fieldIndex === lastRegularIndex ? {
            gridColumn: '1 / -1',
          } : {}),
        }}>
          {field.label && <Box component="span" sx={{ color: 'text.secondary', fontSize: auxFontSize ?? '0.72rem' }}>{field.label}：</Box>}{field.value}
        </Typography>)}
      </Box>;
    })}
  </Box>;
}
