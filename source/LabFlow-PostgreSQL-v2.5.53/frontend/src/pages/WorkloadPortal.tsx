import React, { useEffect, useState, useMemo } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Box, Typography, IconButton, Fab, Button, CircularProgress, Alert, TextField, InputAdornment, Chip } from '@mui/material';
import ArrowBackIcon from '@mui/icons-material/ArrowBack';
import BarChartIcon from '@mui/icons-material/BarChart';
import SearchIcon from '@mui/icons-material/Search';
import SettingsIcon from '@mui/icons-material/Settings';
import GroupCard from '../components/GroupCard';
import RecordsCard from '../components/RecordsCard';
import DivisionChips from '../components/DivisionChips';
import AnalysisPublicAccountPicker from '../components/AnalysisPublicAccountPicker';
import { getAnalysisPublicAccountScope, getGroups, getDivisions, getSetting, type AnalysisPublicAccountCandidate } from '../api/client';
import type { ProjectGroup, Division } from '../types';
import { useUser } from '../UserContext';
import AnnouncementSlot from '../components/AnnouncementSlot';
import { BUSINESS_COLORS } from '../constants/designTokens';

const BORDER_RADIUS = '2px';

const AnalysisPublicAccountPortal: React.FC = () => {
  const navigate = useNavigate();
  const { hasPermission } = useUser();
  return (
    <Box data-tour="analysis-picker">
      <AnalysisPublicAccountPicker
        title="分析检测门户"
        color={BUSINESS_COLORS.analysis.main}
        softColor={BUSINESS_COLORS.analysis.soft}
        announcementPosition="analysis"
        onSelect={account => navigate(`/workload?subject_user_id=${account.id}`)}
        extraAction={(hasPermission('entry:auxiliary') || hasPermission('records:auxiliary:manage')) ? <Box sx={{ mb: 1.5 }}><Button data-tour="wl-portal-aux-btn" variant="outlined" onClick={() => navigate('/auxiliary')}>辅助工作录入与记录</Button></Box> : null}
      />
    </Box>
  );
};

const StandardWorkloadPortal: React.FC<{ selectedDetector?: AnalysisPublicAccountCandidate | null }> = ({ selectedDetector = null }) => {
  const navigate = useNavigate();
  const { hasPermission } = useUser();
  const [gs, setGs] = useState<ProjectGroup[]>([]);
  const [ld, setLd] = useState(true);
  const [er, setEr] = useState('');
  const [sq, setSq] = useState('');
  const [divs, setDivs] = useState<Division[]>([]);
  const [selDiv, setSelDiv] = useState(0);
  // v2.3.64：分析检测门户配色由三类业务令牌统一给出，不再读取可自由填色的配置项。
  const workloadColor = BUSINESS_COLORS.analysis.main;
  const [brandName, setBrandName] = useState('工作量录入');
  const canViewStats = hasPermission('stats:portal:workload');

  useEffect(() => {
    getSetting('portal-styles')
      .then(d => {
        if (d.data?.value) {
          try {
            const ps = JSON.parse(d.data.value);
            if (ps.brandName) setBrandName(ps.brandName);
          } catch {}
        }
      })
      .catch(() => {});
  }, []);

  const lg = async () => {
    setLd(true);
    setEr('');
    try {
      const r = await getGroups({ portal: 'work' });
      if (r.code === 0) setGs(r.data as ProjectGroup[]);
      else setEr(r.message);
    } catch {
      setEr('加载失败');
    } finally {
      setLd(false);
    }
  };

  const ld2 = async () => {
    try {
      const r = await getDivisions({ portal: 'work' });
      if (r.code === 0 && r.data) setDivs(r.data);
    } catch {}
  };

  useEffect(() => { lg(); ld2(); }, []);

  const fg = useMemo(() => {
    let filtered = gs.filter(g => g.show_in_work !== false && !g.name.includes('方法') && g.name !== '研发项目');
    if (sq.trim()) {
      const q = sq.trim().toLowerCase();
      filtered = filtered.filter(g => g.name.toLowerCase().includes(q));
    }
    return filtered;
  }, [gs, sq]);

  const counts = useMemo(() => {
    const m: Record<number, number> = {};
    divs.forEach(d => { m[d.id] = fg.filter(g => g.division_id === d.id).length; });
    return m;
  }, [divs, fg]);

  const display = useMemo(() => selDiv === 0 ? fg : fg.filter(g => g.division_id === selDiv), [fg, selDiv]);
  const totalPending = gs.reduce((sum, g) => sum + (g.rd_record_count || 0), 0);

  if (ld) return <Box sx={{ display: 'flex', justifyContent: 'center', pt: 8 }}><CircularProgress /></Box>;
  if (er) return <Box sx={{ p: 2 }}><Alert severity="error" action={<Typography component="button" onClick={lg} sx={{ cursor: 'pointer', border: 'none', bgcolor: 'transparent', color: 'inherit', textDecoration: 'underline' }}>重试</Typography>}>{er}</Alert></Box>;

  return (
    <Box>
      <AnnouncementSlot position="analysis" mode="modal" />
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5, mb: 3 }}>
        <IconButton className="labflow-back-button" aria-label={selectedDetector ? '返回人员列表' : '返回首页'} onClick={() => navigate(selectedDetector ? '/workload' : '/')} sx={{ bgcolor: `rgba(${parseInt(workloadColor.slice(1,3),16)},${parseInt(workloadColor.slice(3,5),16)},${parseInt(workloadColor.slice(5,7),16)},0.08)`, '&:hover': { bgcolor: `rgba(${parseInt(workloadColor.slice(1,3),16)},${parseInt(workloadColor.slice(3,5),16)},${parseInt(workloadColor.slice(5,7),16)},0.15)` } }}>
          <ArrowBackIcon sx={{ color: workloadColor }} />
        </IconButton>
        <Box sx={{ flex: 1 }}>
          <Typography variant="h5" fontWeight={700} color={workloadColor}>{brandName}</Typography>
          <Typography variant="body2" color="text.secondary">选择实验室，开始录入检测数据</Typography>
          {selectedDetector && <Chip label={`当前归属人员：${selectedDetector.username}`} size="small" color="primary" variant="outlined" sx={{ mt: 0.75, borderRadius: BORDER_RADIUS }} />}
        </Box>
        {canViewStats && (
          <Button data-tour="wl-portal-stats-btn" variant="outlined" startIcon={<BarChartIcon />} onClick={() => navigate(`/stats${selectedDetector ? `?subject_user_id=${selectedDetector.id}` : ''}`)}
            sx={{ borderRadius: BORDER_RADIUS, borderColor: workloadColor, color: workloadColor, '&:hover': { borderColor: workloadColor, bgcolor: `${workloadColor}0a` } }}>
            查看统计
          </Button>
        )}
      </Box>

      <TextField size="small" placeholder="搜索实验室..." value={sq} onChange={e => setSq(e.target.value)} InputProps={{ startAdornment: <InputAdornment position="start"><SearchIcon /></InputAdornment> }} sx={{ mb: 3, maxWidth: 400, '& .MuiOutlinedInput-root': { borderRadius: BORDER_RADIUS } }} />

      <DivisionChips divisions={divs} counts={counts} totalCount={fg.length} selected={selDiv} onSelect={setSelDiv} themeColor={workloadColor} />

      {(hasPermission('entry:auxiliary') || hasPermission('records:auxiliary:manage')) && <Box sx={{ mb: 2 }}><Button data-tour="wl-portal-aux-btn" variant="outlined" sx={{ borderRadius: BORDER_RADIUS }} onClick={() => navigate(`/auxiliary${selectedDetector ? `?subject_user_id=${selectedDetector.id}` : ''}`)}>辅助工作录入与记录</Button></Box>}

      {display.length === 0 ? <Box sx={{ textAlign: 'center', py: 6 }}><Typography color="text.secondary">{sq || selDiv !== 0 ? '未找到' : '暂无分组'}</Typography></Box> : (
        <Box sx={{ display: 'grid', gridTemplateColumns: { xs: 'repeat(2, minmax(0, 1fr))', sm: 'repeat(2, minmax(0, 1fr))', md: 'repeat(3, minmax(0, 1fr))' }, gap: { xs: 1.25, sm: 2.5 } }}>
          <Box data-tour="wl-portal-records"><RecordsCard pendingCount={totalPending} onClick={() => navigate(`/sample-records${selectedDetector ? `?subject_user_id=${selectedDetector.id}` : ''}`)} themeColor={workloadColor} /></Box>
          {display.map((g, idx) => (
            <Box key={g.id} data-tour={idx === 0 ? 'wl-portal-first-group' : undefined}>
              <GroupCard group={g} onClick={() => navigate(`/entry/${g.id}${selectedDetector ? `?subject_user_id=${selectedDetector.id}` : ''}`)} themeColor={workloadColor} />
            </Box>
          ))}
        </Box>
      )}

      <Box sx={{ display: { xs: 'none', md: 'flex' }, gap: 1, mt: 4, justifyContent: 'center' }}>
        <Fab variant="extended" size="small" onClick={() => navigate('/manage')} sx={{ boxShadow: 1 }}><SettingsIcon sx={{ mr: 0.5 }} />管理</Fab>
      </Box>
      <Box sx={{ display: { xs: 'flex', md: 'none' }, position: 'fixed', bottom: 72, right: 16, zIndex: 100, flexDirection: 'column', gap: 1 }}>
        <Fab size="small" onClick={() => navigate('/manage')}><SettingsIcon /></Fab>
      </Box>
    </Box>
  );
};

const WorkloadPortal: React.FC = () => {
  const navigate = useNavigate();
  const { user } = useUser();
  const [searchParams] = useSearchParams();
  const selectedDetectorId = Number(searchParams.get('subject_user_id')) || 0;
  const [scope, setScope] = useState<Awaited<ReturnType<typeof getAnalysisPublicAccountScope>>['data']>(null);
  const [scopeLoading, setScopeLoading] = useState(Boolean(user?.is_analysis_public_account && selectedDetectorId));

  useEffect(() => {
    if (!user?.is_analysis_public_account || !selectedDetectorId) {
      setScopeLoading(false);
      return;
    }
    setScopeLoading(true);
    getAnalysisPublicAccountScope()
      .then(response => setScope(response.code === 0 ? response.data : null))
      .catch(() => setScope(null))
      .finally(() => setScopeLoading(false));
  }, [user?.is_analysis_public_account, selectedDetectorId]);

  if (!user?.is_analysis_public_account) return <StandardWorkloadPortal />;
  if (!selectedDetectorId) return <AnalysisPublicAccountPortal />;
  if (scopeLoading) return <Box sx={{ display: 'flex', justifyContent: 'center', pt: 8 }}><CircularProgress /></Box>;
  const selectedDetector = scope?.accounts.find(account => account.id === selectedDetectorId) || null;
  if (!selectedDetector) return <Box sx={{ p: 2 }}><Alert severity="warning" action={<Button className="labflow-back-button" color="inherit" size="small" onClick={() => navigate('/workload')}>返回人员列表</Button>}>所选人员已不在当前公共账号可用范围内，请重新选择。</Alert></Box>;
  return <StandardWorkloadPortal selectedDetector={selectedDetector} />;
};

export default WorkloadPortal;
