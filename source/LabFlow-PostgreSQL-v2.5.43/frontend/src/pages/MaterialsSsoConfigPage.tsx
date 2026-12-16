import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  Alert, Box, Button, Chip, FormControlLabel, LinearProgress, Paper, Snackbar, Stack, Switch, TextField, Typography,
} from '@mui/material';
import ContentCopyIcon from '@mui/icons-material/ContentCopy';
import KeyIcon from '@mui/icons-material/Key';
import SaveIcon from '@mui/icons-material/Save';
import ManageWorkspace, { ManagePageHeader } from '../components/ManageWorkspace';
import { useUnsavedManagement } from '../components/ManagementContext';
import { getMaterialsSsoConfig, requireApiSuccess, updateMaterialsSsoConfig, type MaterialsSsoConfig } from '../api/client';

function generateSecret(length = 32): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789-_';
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, b => alphabet[b % alphabet.length]).join('');
}

const sourceLabel: Record<MaterialsSsoConfig['secret_source'], string> = {
  database: '数据库配置',
  config: '环境变量 / server-config.toml',
  none: '未配置',
};

export default function MaterialsSsoConfigPage() {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [saveError, setSaveError] = useState('');
  const [message, setMessage] = useState('');
  const [config, setConfig] = useState<MaterialsSsoConfig | null>(null);
  const [enabled, setEnabled] = useState(true);
  const [portalUrl, setPortalUrl] = useState('/wz');
  const [ssoSecret, setSsoSecret] = useState('');
  const [initialState, setInitialState] = useState({ enabled: true, portalUrl: '/wz' });

  const dirty = Boolean(
    config && (enabled !== initialState.enabled || portalUrl.trim() !== initialState.portalUrl || ssoSecret.trim().length > 0),
  );
  useUnsavedManagement('materials-sso', { dirty, label: '物资管理接入' });

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError('');
    try {
      const data = requireApiSuccess(await getMaterialsSsoConfig(), '读取物资管理接入配置失败');
      if (!data) throw new Error('未返回物资管理接入配置');
      setConfig(data);
      setEnabled(data.enabled);
      setPortalUrl(data.portal_url || '/wz');
      setInitialState({ enabled: data.enabled, portalUrl: data.portal_url || '/wz' });
      setSsoSecret('');
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : '读取物资管理接入配置失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleSave = async (event: FormEvent) => {
    event.preventDefault();
    if (saving) return;
    setSaveError('');
    const trimmedUrl = portalUrl.trim();
    if (!trimmedUrl) {
      setSaveError('请填写物资系统地址（如 /wz 或 http://IP:端口/wz）');
      return;
    }
    const trimmedSecret = ssoSecret.trim();
    if (trimmedSecret && trimmedSecret.length < 16) {
      setSaveError('SSO 共享密钥至少需要 16 个字符');
      return;
    }
    setSaving(true);
    try {
      const updated = requireApiSuccess(
        await updateMaterialsSsoConfig({
          enabled,
          portal_url: trimmedUrl,
          ...(trimmedSecret ? { sso_secret: trimmedSecret } : {}),
        }),
        '保存物资管理接入配置失败',
      );
      if (!updated) throw new Error('未返回更新后的配置');
      setConfig(updated);
      setEnabled(updated.enabled);
      setPortalUrl(updated.portal_url);
      setInitialState({ enabled: updated.enabled, portalUrl: updated.portal_url });
      setSsoSecret('');
      setMessage('物资管理接入配置已保存，已立即生效');
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : '保存物资管理接入配置失败');
    } finally {
      setSaving(false);
    }
  };

  const copyText = async (label: string, value: string) => {
    try {
      if (!navigator.clipboard) throw new Error();
      await navigator.clipboard.writeText(value);
      setMessage(`已复制${label}`);
    } catch {
      setMessage(`无法自动复制${label}，请手动选中复制`);
    }
  };

  const ssoTargetPreview = `${(portalUrl.trim() || '/wz').replace(/\/+$/, '')}/sso?ticket=...`;
  const internalVerifyUrl = `${window.location.origin}/api/internal/auth/verify`;

  return (
    <ManageWorkspace activeKey="materials-sso">
      <ManagePageHeader
        title="物资管理接入"
        description="配置首页「物资管理」卡片的单点跳转地址、启用状态与共享签名密钥；保存后立即生效，无需重启服务。"
      />

      {loading && <LinearProgress sx={{ mb: 2 }} />}
      {loadError && (
        <Alert severity="error" sx={{ mb: 2 }} action={<Button color="inherit" size="small" onClick={() => void load()}>重试</Button>}>
          {loadError}
        </Alert>
      )}

      {config && (
        <Paper sx={{ p: 3 }}>
          <Stack direction="row" spacing={1} alignItems="center" flexWrap="wrap" sx={{ mb: 2.5 }}>
            <Chip
              size="small"
              color={config.effective_ready ? 'success' : 'warning'}
              label={config.effective_ready ? '已就绪' : '未就绪'}
            />
            <Chip
              size="small"
              variant="outlined"
              label={`密钥来源：${sourceLabel[config.secret_source]}`}
            />
            <Chip
              size="small"
              variant="outlined"
              label={config.has_secret ? '已保存共享密钥' : '未配置共享密钥'}
            />
          </Stack>

          <Box component="form" onSubmit={handleSave}>
            <Stack spacing={2.5}>
              <FormControlLabel
                control={<Switch checked={enabled} onChange={(_, checked) => setEnabled(checked)} />}
                label="启用「物资管理」单点跳转与账号协同校验"
              />

              <TextField
                fullWidth
                required
                label="物资系统地址（Portal URL）"
                value={portalUrl}
                onChange={e => setPortalUrl(e.target.value)}
                placeholder="/wz 或 http://10.144.144.1:8088/wz"
                helperText={`同域反向代理建议填写 /wz；点击首页卡片后将跳转至：${ssoTargetPreview}`}
              />

              <Box>
                <TextField
                  fullWidth
                  type="password"
                  label="SSO 共享密钥（LABFLOW_MATERIALS_SSO_SECRET）"
                  value={ssoSecret}
                  onChange={e => setSsoSecret(e.target.value)}
                  placeholder={config.has_secret ? '已配置密钥；留空表示保持当前密钥不变' : '请输入至少 16 位密钥，或点击右侧生成'}
                  helperText="用于 HMAC-SHA256 票据签名及 /api/internal/auth/verify 内部认证头 X-LabFlow-Internal-Auth，需与物资管理系统保持完全一致。"
                />
                <Stack direction="row" spacing={1} sx={{ mt: 1 }}>
                  <Button
                    size="small"
                    variant="outlined"
                    startIcon={<KeyIcon />}
                    onClick={() => setSsoSecret(generateSecret(32))}
                  >
                    随机生成 32 位密钥
                  </Button>
                  {ssoSecret.trim() && (
                    <Button
                      size="small"
                      variant="outlined"
                      startIcon={<ContentCopyIcon />}
                      onClick={() => void copyText('新生成的共享密钥', ssoSecret.trim())}
                    >
                      复制当前输入密钥
                    </Button>
                  )}
                </Stack>
              </Box>

              <Alert severity="info" sx={{ '& .MuiAlert-message': { width: '100%' } }}>
                <Typography variant="body2" sx={{ mb: 0.5 }}>
                  物资管理系统后端配置参考：
                </Typography>
                <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} alignItems={{ sm: 'center' }} justifyContent="space-between">
                  <Typography variant="caption" sx={{ fontFamily: 'monospace', wordBreak: 'break-all' }}>
                    账号协同校验接口：{internalVerifyUrl}
                  </Typography>
                  <Button size="small" startIcon={<ContentCopyIcon />} onClick={() => void copyText('校验接口地址', internalVerifyUrl)}>
                    复制地址
                  </Button>
                </Stack>
              </Alert>

              {saveError && <Alert severity="error">{saveError}</Alert>}

              <Box>
                <Button type="submit" variant="contained" startIcon={<SaveIcon />} disabled={saving}>
                  {saving ? '保存中...' : '保存配置'}
                </Button>
              </Box>
            </Stack>
          </Box>
        </Paper>
      )}

      <Snackbar open={Boolean(message)} autoHideDuration={4000} onClose={() => setMessage('')} message={message} />
    </ManageWorkspace>
  );
}
