import { useTranslation } from 'react-i18next';
import { Tile } from '../components/Tile';

interface Props { onClick: () => void; }

export default function ModManagerTile({ onClick }: Props) {
  const { t } = useTranslation();
  return (
    <Tile glyph="💽" title={t('hub.modManager')} onClick={onClick} center>
      <span className="tile__label">{t('hub.modManagerBlurb')}</span>
    </Tile>
  );
}
