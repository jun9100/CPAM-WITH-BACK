export interface TgCommandTemplates {
  addAccount: string;
  queryRemainingTime: string;
  queryRemainingUsage: string;
}

export interface TgModuleConfig {
  enabled: boolean;
  botToken?: string;
  webhookUrl?: string;
  allowedChatIds: string[];
  commandPrefix: string;
  templates: TgCommandTemplates;
  updatedAt?: string;
}
