import { Global, Module } from "@nestjs/common";

import { AppConfigService } from "./config.service";

/**
 * Global so that any module can read configuration without re-importing it,
 * while still receiving it by injection rather than reaching for `process.env`.
 */
@Global()
@Module({
  providers: [{ provide: AppConfigService, useFactory: () => new AppConfigService() }],
  exports: [AppConfigService],
})
export class AppConfigModule {}
