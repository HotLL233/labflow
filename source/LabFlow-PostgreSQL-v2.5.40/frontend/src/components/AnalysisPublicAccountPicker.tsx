import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Alert,
  Avatar,
  Box,
  Chip,
  CircularProgress,
  IconButton,
  InputAdornment,
  Paper,
  TextField,
  Typography,
} from '@mui/material';
import ArrowBackIcon from '@mui/icons-material/ArrowBack';
import ArrowForwardIcon from '@mui/icons-material/ArrowForward';
import SearchIcon from '@mui/icons-material/Search';
import { getAnalysisPublicAccountScope, type AnalysisPublicAccountCandidate } from '../api/client';
import { useUser } from '../UserContext';
import AnnouncementSlot from './AnnouncementSlot';
import { FONT } from '../constants/designTokens';

const BORDER_RADIUS = '2px';

interface AnalysisPublicAccountPickerProps {
  title: string;
  color: string;
  softColor: string;
  announcementPosition: 'analysis' | 'sample_registration';
  onSelect: (account: AnalysisPublicAccountCandidate) => void;
  extraAction?: React.ReactNode;
}

const AnalysisPublicAccountPicker: React.FC<AnalysisPublicAccountPickerProps> = ({
  title,
  color,
  softColor,
  announcementPosition,
  onSelect,
  extraAction,
}) => {
  const navigate = useNavigate();
  const { user } = useUser();
  const [scope, setScope] = useState<Awaited<ReturnType<typeof getAnalysisPublicAccountScope>>['data']>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [searchQuery, setSearchQuery] = useState('');

  useEffect(() => {
    getAnalysisPublicAccountScope()
      .then(response => {
        if (response.code === 0 && response.data) setScope(response.data);
        else setError(response.message || '无法加载分析账号范围');
      })
      .catch(() => setError('无法加载分析账号范围'))
      .finally(() => setLoading(false));
  }, []);

  const matches = (account: AnalysisPublicAccountCandidate) => {
    const query = searchQuery.trim().toLowerCase();
    if (!query) return true;
    return account.username.toLowerCase().includes(query)
      || account.role_names.some(role => role.toLowerCase().includes(query));
  };

  if (loading) return <Box sx={{ display: 'flex', justifyContent: 'center', pt: 8 }}><CircularProgress /></Box>;
  if (error) return <Box sx={{ p: 2 }}><Alert severity="error">{error}</Alert></Box>;
  if (!scope?.accounts.length) {
    return (
      <Box sx={{ p: 2 }}>
        <Alert severity="warning">
          当前公共账号绑定的部门下暂无符合条件的分析检测人员。请确认人员已启用、归属该部门，并分配"分析检测员"或"分析检测组长"角色。
        </Alert>
      </Box>
    );
  }

  return (
    <Box>
      <AnnouncementSlot position={announcementPosition} mode="modal" />
      {extraAction}
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5, mb: 2.5 }}>
        <IconButton
          className="labflow-back-button"
          aria-label="返回首页"
          onClick={() => navigate('/')}
          sx={{ bgcolor: softColor, '&:hover': { bgcolor: softColor } }}
        >
          <ArrowBackIcon sx={{ color }} />
        </IconButton>
        <Box sx={{ flex: 1 }}>
          <Typography variant="h5" fontWeight={700} sx={{ color }}>{title}</Typography>
          <Typography variant="body2" color="text.secondary">选择本次操作的归属人员</Typography>
        </Box>
        <Chip
          label={`公共账号：${user?.username || '-'}`}
          size="small"
          variant="outlined"
          color="primary"
          sx={{ borderRadius: BORDER_RADIUS }}
        />
      </Box>

      <TextField
        size="small"
        fullWidth
        placeholder="搜索姓名、账号或角色"
        value={searchQuery}
        onChange={event => setSearchQuery(event.target.value)}
        InputProps={{ startAdornment: <InputAdornment position="start"><SearchIcon /></InputAdornment> }}
        sx={{ mb: 2.5, '& .MuiOutlinedInput-root': { borderRadius: BORDER_RADIUS } }}
      />

      <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: 'repeat(2, minmax(0, 1fr))', lg: 'repeat(3, minmax(0, 1fr))' }, gap: 1.25 }}>
        {scope.accounts.filter(matches).map(account => (
          <Paper
            key={account.id}
            variant="outlined"
            role="button"
            tabIndex={0}
            onClick={() => onSelect(account)}
            onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') onSelect(account); }}
            sx={{
              p: 1.5,
              display: 'flex',
              alignItems: 'center',
              gap: 1.25,
              cursor: 'pointer',
              borderRadius: BORDER_RADIUS,
              minWidth: 0,
              '&:hover': { borderColor: color, bgcolor: softColor },
            }}
          >
            <Avatar sx={{ width: 42, height: 42, bgcolor: softColor, color, fontWeight: 700, flex: '0 0 auto' }}>
              {account.username.slice(0, 1).toUpperCase()}
            </Avatar>
            <Box sx={{ minWidth: 0, flex: 1 }}>
              <Typography fontWeight={700} noWrap>{account.username}</Typography>
              <Box sx={{ display: 'flex', gap: 0.4, flexWrap: 'wrap', mt: 0.45 }}>
                {account.role_names.map(role => (
                  <Chip
                    key={role}
                    label={role}
                    size="small"
                    color={role === '分析检测组长' ? 'warning' : 'info'}
                    sx={{ height: 20, borderRadius: BORDER_RADIUS, fontSize: FONT.xs }}
                  />
                ))}
              </Box>
            </Box>
            <ArrowForwardIcon fontSize="small" color="action" />
          </Paper>
        ))}
      </Box>
      {scope.accounts.filter(matches).length === 0 && (
        <Typography color="text.secondary" textAlign="center" sx={{ py: 6 }}>未找到匹配人员</Typography>
      )}
    </Box>
  );
};

export default AnalysisPublicAccountPicker;
