import React, { useState, useEffect } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Box, Typography, Paper, Grid, IconButton, Button, CircularProgress, Alert, Chip, useMediaQuery, useTheme } from '@mui/material';
import ArrowBackIcon from '@mui/icons-material/ArrowBack';
import BarChartIcon from '@mui/icons-material/BarChart';
import ScienceIcon from '@mui/icons-material/Science';
import ListAltIcon from '@mui/icons-material/ListAlt';
import { getAnalysisPublicAccountScope, getCurrentRoleDataScopes, getSampleInfoTypes, type AnalysisPublicAccountCandidate } from '../api/client';
import type { SampleInfoType } from '../types';
import { useUser } from '../UserContext';
import AnnouncementSlot from '../components/AnnouncementSlot';
import AnalysisPublicAccountPicker from '../components/AnalysisPublicAccountPicker';
import { BUSINESS_COLORS } from '../constants/designTokens';
import SvgSquircleCard from '../components/SvgSquircleCard';
import { toRgba } from '../utils/squirclePath';


const R = '12px';

// 为不同检测类型分配一个合适的图标（通用科学图标）
const pickIcon = () => <ScienceIcon sx={{ fontSize: 48 }} />;

/** 合法的 6 位十六进制颜色，只有这种才能安全拼接透明后缀 */
const HEX6 = /^#[0-9a-fA-F]{6}$/;

/**
 * v2.3.65：卡片配色取检测类型自身的 color。
 * 管理端可自由填写色值；填写不合法或为空时回落到「样品信息登记」业务色，
 * 避免拼出非法的 #RRGGBBAA 导致底色透明、看起来像“配色不生效”。
 */
const typeColor = (cat: SampleInfoType): string => {
  const value = (cat.color || '').trim();
  return HEX6.test(value) ? value : BUSINESS_COLORS.info.main;
};

const StandardSampleInfoHome: React.FC<{ selectedDetector?: AnalysisPublicAccountCandidate | null }> = ({ selectedDetector = null }) => {
  const n = useNavigate();
  const theme = useTheme();
  const isMobile = useMediaQuery(theme.breakpoints.down('sm'));
  const { hasPermission } = useUser();

  const [cats, setCats] = useState<SampleInfoType[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    setLoading(true);
    Promise.all([getSampleInfoTypes(), getCurrentRoleDataScopes()])
      .then(([types, scopes]) => {
        if (!active || types.code !== 0 || !types.data) return;
        const visible = scopes.code === 0 && scopes.data?.has_sample_info_type_scope
          ? types.data.filter((item) => scopes.data!.sample_info_type_keys.includes(item.type_key))
          : types.data;
        setCats(visible);
      })
      .catch((e: any) => { if (active) setError(e.message || '加载检测类型失败'); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, []);

  const subjectQuery = selectedDetector ? `?subject_user_id=${selectedDetector.id}` : '';
  const typeEntryPath = (typeKey: string) =>
    `/sample-info/entry?type=${encodeURIComponent(typeKey)}${selectedDetector ? `&subject_user_id=${selectedDetector.id}` : ''}`;

  return (
    <Box sx={{ maxWidth: 900, mx: 'auto', mt: { xs: 1, md: 3 }, px: { xs: 1, md: 2 } }}>
      <AnnouncementSlot position="sample_registration" mode="modal" />
      {/* 顶部标题栏 */}
    
      <Box sx={{ display: 'flex', alignItems: 'center', mb: 3, gap: 1 }}>
        <IconButton className="labflow-back-button" aria-label={selectedDetector ? '返回人员列表' : '返回首页'} onClick={() => n(selectedDetector ? '/sample-info' : '/')} size="small"><ArrowBackIcon /></IconButton>
        <Box sx={{ flex: 1 }}>
          <Typography variant="h5" fontWeight={700} sx={{ color: BUSINESS_COLORS.info.main }}>样品信息登记</Typography>
          <Typography variant="body2" color="text.secondary">ICP、热分析、质谱等原样品基础信息填写</Typography>
          {selectedDetector && <Chip label={`当前归属人员：${selectedDetector.username}`} size="small" color="primary" variant="outlined" sx={{ mt: 0.75, borderRadius: '6px' }} />}
        </Box>
        {hasPermission('stats:portal:sample-info') && <Button data-tour="si-portal-stats-btn" variant="outlined" startIcon={<BarChartIcon />} onClick={() => n(`/sample-info/stats${subjectQuery}`)}
          sx={{ borderColor: BUSINESS_COLORS.info.main, color: BUSINESS_COLORS.info.main, '&:hover': { borderColor: BUSINESS_COLORS.info.main, bgcolor: BUSINESS_COLORS.info.soft } }}>
          查看统计
        </Button>}
      </Box>
    
    
      {loading ? (
        <Box sx={{ textAlign: 'center', py: 8 }}><CircularProgress size={36} /></Box>
      ) : error ? (
        <Alert severity="error" sx={{ borderRadius: '8px' }}>{error}</Alert>
      ) : cats.length === 0 ? (
        <Alert severity="info" sx={{ borderRadius: '8px' }}>
          暂无检测类型，请在「管理 → 样品信息登记管理」中添加检测类型。
        </Alert>
      ) : (
        <>
          {/* 大类卡片（从数据库读取） */}
    
          <Grid data-tour="si-types" container spacing={3} sx={{ mb: 4 }}>
            {cats.map((cat, idx) => {
              const accent = typeColor(cat);
              return (
              <Grid item xs={12} sm={6} key={cat.type_key}>
                <SvgSquircleCard
                  radius={12}
                  lift
                  background={`linear-gradient(145deg, #ffffff, ${accent}1a)`}
                  accentColor={accent}
                  focusColor={accent}
                  contentPadding={isMobile ? 26 : 34}
                  contentAlign="center"
                  shadowRest={`drop-shadow(0 10px 24px ${toRgba(accent, 0.14)})`}
                  shadowHover={`drop-shadow(0 14px 28px ${toRgba(accent, 0.2)})`}
                  role="button"
                  tabIndex={0}
                  data-tour={idx === 0 ? 'si-first-type' : undefined}
                  onClick={() => n(typeEntryPath(cat.type_key))}
                  onKeyDown={event => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault();
                      n(typeEntryPath(cat.type_key));
                    }
                  }}
                >
                  <Box sx={{ mb: 1.5, color: accent }}>{pickIcon()}</Box>
                  <Typography variant="h6" fontWeight={700} sx={{ color: accent }} gutterBottom>{cat.label}</Typography>
                  <Typography variant="body2" color="text.secondary">{cat.description || cat.type_key}</Typography>
                </SvgSquircleCard>
              </Grid>
              );
            })}
          </Grid>
    
        </>
      )}
    
      {/* 底部链接 */}
      <Box sx={{ textAlign: 'center' }}>
        <Paper
          elevation={0}
          onClick={() => n(`/sample-info/entry${subjectQuery}`)}
          sx={{
            display: 'inline-flex', alignItems: 'center', gap: 1, px: 3, py: 1.5, borderRadius: R, cursor: 'pointer',
            border: `1px solid ${BUSINESS_COLORS.info.main}`, color: BUSINESS_COLORS.info.main,
            transition: 'all 0.2s',
            '&:hover': { bgcolor: BUSINESS_COLORS.info.soft },
          }}
        >
          <ListAltIcon sx={{ fontSize: 22 }} />
          <Typography variant="body2" fontWeight={600}>查看全部登记记录</Typography>
        </Paper>
      </Box>
    </Box>
  );

};

const SampleInfoHome: React.FC = () => {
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

  if (!user?.is_analysis_public_account) return <StandardSampleInfoHome />;
  if (!selectedDetectorId) {
    return (
      <Box data-tour="analysis-picker" sx={{ maxWidth: 900, mx: 'auto', mt: { xs: 1, md: 3 }, px: { xs: 1, md: 2 } }}>
        <AnalysisPublicAccountPicker
          title="样品信息登记"
          color={BUSINESS_COLORS.info.main}
          softColor={BUSINESS_COLORS.info.soft}
          announcementPosition="sample_registration"
          onSelect={account => navigate(`/sample-info?subject_user_id=${account.id}`)}
        />
      </Box>
    );
  }
  if (scopeLoading) return <Box sx={{ display: 'flex', justifyContent: 'center', pt: 8 }}><CircularProgress /></Box>;
  const selectedDetector = scope?.accounts.find(account => account.id === selectedDetectorId) || null;
  if (!selectedDetector) {
    return (
      <Box sx={{ p: 2 }}>
        <Alert
          severity="warning"
          action={<Button className="labflow-back-button" color="inherit" size="small" onClick={() => navigate('/sample-info')}>返回人员列表</Button>}
        >
          所选人员已不在当前公共账号可用范围内，请重新选择。
        </Alert>
      </Box>
    );
  }
  return <StandardSampleInfoHome selectedDetector={selectedDetector} />;
};

export default SampleInfoHome;
