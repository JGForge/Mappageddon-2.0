import { supabase } from './config.js';

export class CampaignRealtimeSync {
  constructor(handlers = {}) {
    this.handlers = handlers;
    this.channel = null;
    this.campaignId = null;
  }

  async subscribe(campaignId) {
    await this.teardown();
    this.campaignId = campaignId;

    this.channel = supabase
      .channel(`campaign-sync:${campaignId}`)
      .on(
        'postgres_changes',
        {
          event: 'UPDATE',
          schema: 'public',
          table: 'campaigns',
          filter: `id=eq.${campaignId}`
        },
        (payload) => this.handlers.onCampaignUpdate?.(payload.new)
      )
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'campaign_members',
          filter: `campaign_id=eq.${campaignId}`
        },
        () => this.handlers.onMembersChanged?.()
      )
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'maps',
          filter: `campaign_id=eq.${campaignId}`
        },
        (payload) => this.handlers.onMapEvent?.(payload)
      )
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'tokens',
          filter: `campaign_id=eq.${campaignId}`
        },
        (payload) => this.handlers.onTokenEvent?.(payload)
      )
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'chat_messages',
          filter: `campaign_id=eq.${campaignId}`
        },
        (payload) => this.handlers.onChatInsert?.(payload.new)
      )
      .on('broadcast', { event: 'map-ping' }, ({ payload }) => {
        this.handlers.onMapPing?.(payload);
      })
      .subscribe();
  }

  broadcastPing(pingPayload) {
    if (!this.channel) return;
    this.channel.send({
      type: 'broadcast',
      event: 'map-ping',
      payload: pingPayload
    });
  }

  async teardown() {
    if (this.channel) {
      await supabase.removeChannel(this.channel);
      this.channel = null;
    }
    this.campaignId = null;
  }
}
