import '@rainbow-me/rainbowkit/styles.css';
import {getTranslations} from 'next-intl/server';
import {Iconfont} from '@/components/icon-font';
import {Link} from '@/i18n/navigation';
import {createMetadata, normalizeLocale} from '@/lib/metadata';
import {MarketProviders} from './wallet';
import {Market} from './market';
import styles from './market.module.scss';

type Props = {params: Promise<{locale: string}>};

export async function generateMetadata({params}: Props) {
  const locale = normalizeLocale((await params).locale);
  const t = await getTranslations({locale, namespace: 'NftMarket'});
  return createMetadata({
    title: t('title'),
    description: t('description'),
    locale,
    path: '/projects/nft-marketplace',
  });
}

export default async function NftMarketplacePage({params}: Props) {
  const locale = normalizeLocale((await params).locale);
  const t = await getTranslations({locale, namespace: 'NftMarket'});

  return (
    <div className="container-wrap">
      <header className={styles.header}>
        <div className="o-title">
          <Iconfont name="icon-project" size={42} tx={-8} />
          <h1 className="o-title-text">{t('title')}</h1>
        </div>
        <p className="o-desc">{t('description')}</p>
        <div className="toolbar">
          <Link className={styles.link} href="/blog/nft-marketplace-guide">{t('guide')}</Link>
          <Link className={styles.link} href="/blog/nft-marketplace-contracts">{t('contracts')}</Link>
        </div>
      </header>
      <MarketProviders locale={locale}>
        <Market />
      </MarketProviders>
    </div>
  );
}
