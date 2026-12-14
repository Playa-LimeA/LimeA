import type { TFunction } from 'i18next';

/** 清单里声明的能力标识转成可读名称；未收录的标识原样显示，便于核对。 */
export function pluginPermissionLabel(t: TFunction<'shell'>, permission: string): string {
  switch (permission) {
    case 'fs:plugin-data':
      return t('pluginManager.localData');
    case 'character:avatar':
      return t('pluginManager.characterAvatar');
    case 'character:town-state':
      return t('pluginManager.characterTownState');
    case 'character:town-residents':
      return t('pluginManager.characterTownResidents');
    case 'character:town-resident-avatars':
      return t('pluginManager.characterTownResidentAvatars');
    case 'character:town-events':
      return t('pluginManager.characterTownEvents');
    case 'model-provider:local-gateway':
      return t('pluginManager.modelProviderLocalGateway');
    default:
      return permission;
  }
}
