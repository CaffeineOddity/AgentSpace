/**
 * DSH llm-pi-ai 运行期热注册适配器（Adapter 模式）。
 * 允许 /agy refresh 与管理台在不重启 dsh web 的情况下实时更新可用模型。
 */
import type { PiAiProviderProfileLike, PiAiProviderRegistrationLike, PiAiProvidersLike } from '../types.ts'

export interface LiveRegistrarPort {
  isAvailable(): boolean
  isRegistered(): boolean
  sync(providerId: string, profile: PiAiProviderProfileLike): boolean
  dispose(): void
}

export class PiAiLiveRegistrar implements LiveRegistrarPort {
  private providers: PiAiProvidersLike | null = null
  private registration: PiAiProviderRegistrationLike | null = null
  private currentProviderId = ''

  attach(providers: PiAiProvidersLike): () => void {
    this.providers = providers
    return () => {
      if (this.providers === providers) {
        this.dispose()
        this.providers = null
      }
    }
  }

  isAvailable(): boolean {
    return this.providers !== null
  }

  isRegistered(): boolean {
    return this.registration !== null
  }

  sync(providerId: string, profile: PiAiProviderProfileLike): boolean {
    if (!this.providers) return false
    if (!profile.models || profile.models.length === 0) return false

    if (this.registration && this.currentProviderId === providerId) {
      this.registration.replace(profile)
      return true
    }

    this.dispose()
    this.registration = this.providers.register(providerId, profile)
    this.currentProviderId = providerId
    return true
  }

  dispose(): void {
    const reg = this.registration
    this.registration = null
    this.currentProviderId = ''
    if (reg) {
      try {
        reg()
      } catch {
        // 卸载阶段忽略释放异常
      }
    }
  }
}
