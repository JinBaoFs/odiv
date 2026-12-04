'use client';

import {ConnectButton, getDefaultConfig, RainbowKitProvider, darkTheme, lightTheme} from '@rainbow-me/rainbowkit';
import {injectedWallet} from '@rainbow-me/rainbowkit/wallets';
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {useTranslations} from 'next-intl';
import {useTheme} from 'next-themes';
import {useState, type ReactNode} from 'react';
import {http, WagmiProvider} from 'wagmi';
import {sepolia} from 'wagmi/chains';
import {rpcUrl} from './chain';

const projectId = process.env.NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID?.trim();
const config = getDefaultConfig({
  appName: 'oDiv NFT Marketplace',
  projectId: projectId || 'injected-wallet-only',
  wallets: projectId ? undefined : [{groupName: 'Browser', wallets: [injectedWallet]}],
  chains: [sepolia],
  ssr: true,
  transports: {[sepolia.id]: http(rpcUrl)},
});

const themeOptions = {accentColor: 'var(--primary)', borderRadius: 'medium'} as const;
const colors = {
  modalBackground: 'var(--background)',
  modalBorder: 'var(--border)',
  modalText: 'var(--text)',
  modalTextSecondary: 'var(--text-muted)',
  actionButtonSecondaryBackground: 'var(--background-02)',
  profileForeground: 'var(--background-02)',
  generalBorder: 'var(--border)',
  menuItemBackground: 'var(--background-02)',
  connectButtonBackground: 'var(--background-02)',
  connectButtonText: 'var(--text)',
};
const light = lightTheme(themeOptions);
const dark = darkTheme(themeOptions);
Object.assign(light.colors, colors);
Object.assign(dark.colors, colors);

export function MarketProviders({children, locale}: {children: ReactNode; locale: 'zh' | 'en'}) {
  const [queryClient] = useState(() => new QueryClient({defaultOptions: {queries: {retry: false, staleTime: 20_000}}}));
  const {resolvedTheme} = useTheme();
  return (
    <WagmiProvider config={config}>
      <QueryClientProvider client={queryClient}>
        <RainbowKitProvider initialChain={sepolia} locale={locale === 'zh' ? 'zh-CN' : 'en-US'} theme={resolvedTheme === 'light' ? light : dark}>
          {children}
        </RainbowKitProvider>
      </QueryClientProvider>
    </WagmiProvider>
  );
}

export function WalletButton() {
  const t = useTranslations('NftMarket');
  return (
    <ConnectButton.Custom>
      {({account, chain, mounted, openAccountModal, openChainModal, openConnectModal}) => (
        <button
          type="button"
          className={mounted && account ? 'button' : 'button primary'}
          disabled={!mounted}
          onClick={!account || !chain ? openConnectModal : chain.unsupported ? openChainModal : openAccountModal}
        >
          {!mounted || !account || !chain ? t('connect') : chain.unsupported ? t('switchNetwork') : account.displayName}
        </button>
      )}
    </ConnectButton.Custom>
  );
}
