/* Email constants shared by the Email UI modules. */

export const DOCS_URL = 'https://github.com/earlybird-debug/beast/blob/main/docs/EMAIL.md';

export const GOOGLE_CLIENTS_URL = 'https://console.cloud.google.com/auth/clients';

export const GOOGLE_LIBRARY_URL = 'https://console.cloud.google.com/apis/library/gmail.googleapis.com';

export const GOOGLE_AUDIENCE_URL = 'https://console.cloud.google.com/auth/audience';

export const GOOGLE_DATA_URL = 'https://console.cloud.google.com/auth/scopes';

export const MICROSOFT_APPS_URL = 'https://entra.microsoft.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade';

export const PROVIDERS = {
  google: {
    id: 'google',
    label: 'Gmail',
    providerLabel: 'Google',
    service: 'Gmail API',
    badge: 'G',
    configKey: 'googleClientId',
    configInput: 'google',
    permissionName: 'gmail.readonly',
    sendPermissionName: 'gmail.send',
  },
  microsoft: {
    id: 'microsoft',
    label: 'Outlook',
    providerLabel: 'Microsoft',
    service: 'Microsoft Graph',
    badge: 'O',
    configKey: 'microsoftClientId',
    configInput: 'microsoft',
    permissionName: 'Mail.Read',
    sendPermissionName: 'Mail.Send',
  },
};

export const DRAFT_KINDS = new Set(['new', 'reply', 'replyAll', 'forward']);

export const EMAIL_PAGE_SIZE = 25;

export const MAX_IMAGES_PER_CLICK = 20;
