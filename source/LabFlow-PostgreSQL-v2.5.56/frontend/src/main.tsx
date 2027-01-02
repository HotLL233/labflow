import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { ThemeProvider, createTheme } from '@mui/material/styles';
import CssBaseline from '@mui/material/CssBaseline';
import App from './App';
import './styles/index.css';
import './styles/global-fix.css';  // v0.3.21 隐藏number input spinner
import type { ThemeSettings } from './types';
import { FONT, CORNER } from './constants/designTokens';

/**
 * 连续曲率圆角（小元素近似轨）：支持 corner-shape: squircle 的浏览器（Chrome/Edge 139+）
 * 自动开启并乘 CORNER.scale 补偿；不支持时保持原普通圆角，零回归。
 */
const supportsSquircle =
  typeof CSS !== 'undefined' && typeof CSS.supports === 'function' && CSS.supports('corner-shape: squircle');
const cornerScale = supportsSquircle ? CORNER.scale : 1;
const squircle = supportsSquircle
  ? ({ cornerShape: CORNER.shape } as React.CSSProperties)
  : {};
/** squircle 左右目标补偿：小按钮弯曲角吃进视觉边距，仅在支持 squircle 时加 +1~2px */
const sqPadM = supportsSquircle ? 1 : 0;
const sqPadS = supportsSquircle ? 2 : 0;
import {
  ThemeSettingsProvider,
  fetchThemeSettings,
  readCachedTheme,
  writeCachedTheme,
} from './ThemeSettingsContext';

function buildMuiTheme(themeSettings: ThemeSettings | null) {
  const primary = themeSettings?.primaryColor || '#667eea';
  const secondary = themeSettings?.secondaryColor || '#764ba2';
  const bg = themeSettings?.bgColor || '#f8fafc';
  const rawRadius = themeSettings?.cardRadius;
  const radius = rawRadius == null || rawRadius === 2 ? 8 : rawRadius;

  return createTheme({
    palette: {
      primary: { main: primary },
      secondary: { main: secondary },
      background: { default: bg },
    },
    shape: { borderRadius: radius },
    typography: {
      fontFamily: [
        '-apple-system',
        'BlinkMacSystemFont',
        '"Segoe UI"',
        'Roboto',
        '"Helvetica Neue"',
        'Arial',
        '"Noto Sans SC"',
        'sans-serif',
      ].join(','),
      /*
       * v2.3.64：字号阶梯集中在此声明，组件里不再各自写字号。
       * 正文阶梯 6 档，与 constants/designTokens.ts 的 FONT 一一对应：
       *   12 caption/overline   13 subtitle2   14 body2
       *   16 body1/subtitle1    20 h6           24 h5
       * 下列数值等于 v2.3.63 的实际渲染尺寸，本版收敛的是散落的 35 种行内写法，
       * 不改变既有字号大小，因此移动端与桌面端都不会出现尺寸突变。
       */
      h4: { fontSize: '2.125rem', fontWeight: 700 },
      h5: { fontSize: FONT.xl, fontWeight: 700 },
      h6: { fontSize: FONT.lg, fontWeight: 700 },
      subtitle1: { fontSize: FONT.md, fontWeight: 600 },
      subtitle2: { fontSize: FONT.base, fontWeight: 700 },
      body1: { fontSize: FONT.md },
      body2: { fontSize: FONT.base },
      caption: { fontSize: FONT.xs },
      overline: { fontSize: FONT.xs },
    },
    components: {
      MuiPaper: {
        styleOverrides: {
          root: { backgroundImage: 'none' },
          rounded: { borderRadius: Math.min(radius + 2, 12) * cornerScale, ...squircle },
          elevation1: { boxShadow: '0 4px 20px rgba(0,0,0,0.06), 0 1px 3px rgba(0,0,0,0.04)' },
          elevation2: { boxShadow: '0 8px 30px rgba(0,0,0,0.08), 0 2px 6px rgba(0,0,0,0.04)' },
        },
      },
      MuiOutlinedInput: {
        styleOverrides: {
          root: { borderRadius: Math.min(radius, 10) * cornerScale, ...squircle },
        },
      },
      MuiButton: {
        styleOverrides: {
          root: {
            borderRadius: Math.min(radius, 10) * cornerScale,
            ...squircle,
            lineHeight: 1.4,
            textTransform: 'none',
            fontWeight: 600,
            '&.labflow-back-button': {
              backgroundColor: '#eef2ff',
              color: primary,
              border: `1.5px solid ${primary}66`,
              borderRadius: Math.min(radius, 10) * cornerScale,
              ...squircle,
              minHeight: 34,
              '@media (pointer: coarse)': {
                minHeight: 36,
              },
              padding: `6px ${14 + sqPadM}px`,
              fontSize: 13.5,
              lineHeight: 1.4,
              fontWeight: 700,
              boxShadow: '0 1px 3px rgba(15, 23, 42, 0.08)',
              transition: 'background-color 160ms ease, border-color 160ms ease, color 160ms ease, box-shadow 160ms ease',
              '& .MuiButton-startIcon': {
                marginLeft: -3,
                marginRight: 5,
                transition: 'transform 160ms ease',
              },
              '&:hover': {
                backgroundColor: '#e0e7ff',
                borderColor: primary,
                color: primary,
                boxShadow: '0 3px 8px rgba(102, 126, 234, 0.22)',
                '& .MuiButton-startIcon': { transform: 'translateX(-2px)' },
              },
            },
          },
          sizeMedium: {
            minHeight: 32,
            '@media (pointer: coarse)': {
              minHeight: 36,
            },
          },
          sizeSmall: {
            minHeight: 28,
            '@media (pointer: coarse)': {
              minHeight: 36,
            },
            '& .MuiButton-startIcon': {
              marginLeft: -3,
              marginRight: 5,
            },
            '& .MuiButton-endIcon': {
              marginLeft: 5,
              marginRight: -3,
            },
          },
          sizeLarge: {
            minHeight: 38,
            '@media (pointer: coarse)': {
              minHeight: 40,
            },
          },
          containedSizeMedium: {
            padding: `6px ${16 + sqPadM}px`,
          },
          outlinedSizeMedium: {
            padding: `5px ${15 + sqPadM}px`,
          },
          textSizeMedium: {
            padding: `6px ${8 + (supportsSquircle ? 2 : 0)}px`,
          },
          containedSizeSmall: {
            padding: `4px ${10 + sqPadS}px`,
          },
          outlinedSizeSmall: {
            padding: `3px ${9 + sqPadS}px`,
          },
          textSizeSmall: {
            padding: `4px ${5 + sqPadS}px`,
          },
          containedSizeLarge: {
            padding: `8px ${22 + sqPadM}px`,
          },
          outlinedSizeLarge: {
            padding: `7px ${21 + sqPadM}px`,
          },
          textSizeLarge: {
            padding: `8px ${11 + (supportsSquircle ? 2 : 0)}px`,
          },
          startIcon: {
            marginLeft: -4,
            marginRight: 6,
          },
          endIcon: {
            marginLeft: 6,
            marginRight: -4,
          },
        },
      },
      MuiIconButton: {
        styleOverrides: {
          root: {
            '&.labflow-back-button': {
              width: 36,
              height: 36,
              borderRadius: Math.min(radius + 2, 10) * cornerScale,
              ...squircle,
              backgroundColor: '#eef2ff',
              color: primary,
              border: `1.5px solid ${primary}66`,
              boxShadow: '0 1px 3px rgba(15, 23, 42, 0.08)',
              transition: 'background-color 160ms ease, border-color 160ms ease, color 160ms ease, box-shadow 160ms ease, transform 120ms ease',
              '&:hover': {
                backgroundColor: '#e0e7ff',
                borderColor: primary,
                color: primary,
                boxShadow: '0 3px 8px rgba(102, 126, 234, 0.22)',
              },
              '&:active': {
                transform: 'scale(0.96)',
              },
            },
          },
        },
      },
      MuiChip: {
        styleOverrides: { root: { borderRadius: Math.min(radius, 6) * cornerScale, ...squircle } },
      },
      MuiMenu: {
        styleOverrides: { paper: { borderRadius: Math.min(radius + 2, 12) * cornerScale, ...squircle } },
      },
      MuiDialog: {
        styleOverrides: { paper: { borderRadius: Math.min(radius + 2, 12) * cornerScale, ...squircle } },
      },
    },
    breakpoints: {
      values: { xs: 0, sm: 640, md: 768, lg: 1200, xl: 1536 },
    },
  });
}

const initialCachedTheme = readCachedTheme();

const RootApp: React.FC = () => {
  const [themeSettings, setThemeSettings] = useState<ThemeSettings | null>(initialCachedTheme);
  const lastJsonRef = useRef<string>(initialCachedTheme ? JSON.stringify(initialCachedTheme) : '');

  const handleThemeUpdate = useCallback((next: ThemeSettings) => {
    const serialized = JSON.stringify(next);
    if (serialized === lastJsonRef.current) return;
    lastJsonRef.current = serialized;
    setThemeSettings(next);
  }, []);

  useEffect(() => {
    let cancelled = false;
    void fetchThemeSettings().then(fetched => {
      if (cancelled || !fetched) return;
      const serialized = JSON.stringify(fetched);
      if (serialized === lastJsonRef.current) return;
      lastJsonRef.current = serialized;
      writeCachedTheme(fetched);
      setThemeSettings(fetched);
    });
    return () => { cancelled = true; };
  }, []);

  const theme = useMemo(() => buildMuiTheme(themeSettings), [themeSettings]);

  return (
    <ThemeSettingsProvider initialSettings={themeSettings} onUpdate={handleThemeUpdate}>
      <ThemeProvider theme={theme}>
        <CssBaseline />
        <BrowserRouter>
          <App />
        </BrowserRouter>
      </ThemeProvider>
    </ThemeSettingsProvider>
  );
};

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <RootApp />
  </React.StrictMode>
);
