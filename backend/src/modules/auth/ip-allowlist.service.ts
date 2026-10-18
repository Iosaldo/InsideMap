import { Inject, Injectable } from "@nestjs/common";

import { ipAllowed } from "../../infrastructure/net/cidrs";
import { AppError } from "../../common/errors/app-error";
import { SETTINGS_REPOSITORY, type SettingsRepository } from "../../ports";

/**
 * Organization IP allowlists.
 *
 * Empty list = unrestricted. A missing client address against a non-empty list
 * is a refusal. Inbound provider webhooks never consult this: they authenticate
 * by HMAC and arrive from the provider's own egress, which the customer cannot
 * usefully list.
 */
@Injectable()
export class IpAllowlistService {
  constructor(@Inject(SETTINGS_REPOSITORY) private readonly settings: SettingsRepository) {}

  async assertAllowed(organizationId: string, ip: string | null | undefined): Promise<void> {
    const settings = await this.settings.find(organizationId);
    if (ipAllowed(ip, settings.allowedCidrs)) return;
    throw AppError.ipNotAllowed();
  }
}
