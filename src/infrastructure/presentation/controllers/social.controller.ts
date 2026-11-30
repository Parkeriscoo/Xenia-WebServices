import {
  BadRequestException,
  Body,
  ConsoleLogger,
  Controller,
  NotFoundException,
  Post,
} from '@nestjs/common';
import { QueryBus } from '@nestjs/cqrs';
import { ApiProperty, ApiTags } from '@nestjs/swagger';
import { randomUUID } from 'crypto';
import Player from 'src/domain/aggregates/Player';
import Xuid from 'src/domain/value-objects/Xuid';
import { GetPlayerQuery } from 'src/application/queries/GetPlayerQuery';
import { GetPlayersQuery } from 'src/application/queries/GetPlayersQuery';

// Game invites and Xbox Live style parties.
//
// Everything here is short lived, so it is kept in memory instead of MongoDB.
// Invites expire after INVITE_TTL_MS, parties disappear when the last member
// leaves or stops polling for PARTY_MEMBER_TTL_MS.

const INVITE_TTL_MS = 5 * 60 * 1000;
const PARTY_MEMBER_TTL_MS = 60 * 1000;
const MAX_PARTY_MEMBERS = 8;
const MAX_PENDING_INVITES = 20;

export type InviteKind = 'game' | 'party';

interface Invite {
  id: string;
  kind: InviteKind;
  fromXuid: string;
  fromGamertag: string;
  toXuid: string;
  titleId: string;
  sessionId: string;
  partyId: string;
  message: string;
  created: number;
}

interface Party {
  id: string;
  leaderXuid: string;
  // xuid -> last time this member polled
  members: Map<string, number>;
  created: number;
}

export class InviteSendRequest {
  @ApiProperty()
  fromXuid: string;
  @ApiProperty({ type: [String] })
  toXuids: string[];
  @ApiProperty({ required: false })
  titleId?: string;
  @ApiProperty({ required: false })
  sessionId?: string;
  @ApiProperty({ required: false })
  message?: string;
}

export class SocialPollRequest {
  @ApiProperty()
  xuid: string;
}

export class PartyInviteRequest {
  @ApiProperty()
  fromXuid: string;
  @ApiProperty({ type: [String] })
  toXuids: string[];
}

export class PartyJoinRequest {
  @ApiProperty()
  xuid: string;
  @ApiProperty()
  partyId: string;
}

export class PartyKickRequest {
  @ApiProperty()
  xuid: string;
  @ApiProperty()
  targetXuid: string;
}

export interface InviteResponse {
  id: string;
  kind: InviteKind;
  fromXuid: string;
  fromGamertag: string;
  titleId: string;
  sessionId: string;
  partyId: string;
  message: string;
  ageSeconds: number;
}

export interface PartyMemberResponse {
  xuid: string;
  gamertag: string;
  titleId: string;
  sessionId: string;
  isLeader: boolean;
}

export interface PartyResponse {
  partyId: string;
  leaderXuid: string;
  members: PartyMemberResponse[];
}

export interface SocialPollResponse {
  invites: InviteResponse[];
  party: PartyResponse | null;
}

@ApiTags('Social')
@Controller('/social')
export class SocialController {
  private static invites = new Map<string, Invite[]>(); // toXuid -> invites
  private static parties = new Map<string, Party>(); // partyId -> party
  private static playerParty = new Map<string, string>(); // xuid -> partyId

  constructor(
    private readonly logger: ConsoleLogger,
    private readonly queryBus: QueryBus,
  ) {
    this.logger.setContext(SocialController.name);
  }

  private parseXuid(value: string): Xuid {
    try {
      return new Xuid(value);
    } catch {
      throw new BadRequestException(`Invalid XUID: ${value}`);
    }
  }

  private parseXuids(values: string[]): Xuid[] {
    if (!Array.isArray(values)) {
      throw new BadRequestException('toXuids must be an array');
    }

    const xuids: Xuid[] = [];

    for (const value of values) {
      try {
        xuids.push(new Xuid(value));
      } catch {
        this.logger.warn(`Ignoring invalid XUID: ${value}`);
      }
    }

    return xuids;
  }

  private async getGamertag(xuid: Xuid): Promise<string> {
    const player: Player = await this.queryBus.execute(
      new GetPlayerQuery(xuid),
    );

    return player?.gamertag?.value ?? xuid.value;
  }

  private pruneExpired() {
    const now = Date.now();

    for (const [to, list] of SocialController.invites) {
      const alive = list.filter((i) => now - i.created < INVITE_TTL_MS);

      if (alive.length) {
        SocialController.invites.set(to, alive);
      } else {
        SocialController.invites.delete(to);
      }
    }

    for (const party of SocialController.parties.values()) {
      for (const [xuid, last_seen] of party.members) {
        if (now - last_seen > PARTY_MEMBER_TTL_MS) {
          this.logger.verbose(`Party ${party.id}: ${xuid} timed out`);
          this.removeFromParty(xuid);
        }
      }
    }
  }

  private enqueueInvite(invite: Invite) {
    const list = SocialController.invites.get(invite.toXuid) ?? [];

    // Replace an older invite of the same kind from the same sender.
    const filtered = list.filter(
      (i) => !(i.fromXuid === invite.fromXuid && i.kind === invite.kind),
    );

    filtered.push(invite);

    while (filtered.length > MAX_PENDING_INVITES) {
      filtered.shift();
    }

    SocialController.invites.set(invite.toXuid, filtered);
  }

  private removeFromParty(xuid: string) {
    const party_id = SocialController.playerParty.get(xuid);

    if (!party_id) {
      return;
    }

    SocialController.playerParty.delete(xuid);

    const party = SocialController.parties.get(party_id);

    if (!party) {
      return;
    }

    party.members.delete(xuid);

    if (party.members.size === 0) {
      SocialController.parties.delete(party_id);
      this.logger.verbose(`Party ${party_id} disbanded`);
      return;
    }

    if (party.leaderXuid === xuid) {
      party.leaderXuid = party.members.keys().next().value;
    }
  }

  private getOrCreateParty(leader: string): Party {
    const existing_id = SocialController.playerParty.get(leader);

    if (existing_id && SocialController.parties.has(existing_id)) {
      return SocialController.parties.get(existing_id);
    }

    const party: Party = {
      id: randomUUID().replace(/-/g, '').substring(0, 16).toUpperCase(),
      leaderXuid: leader,
      members: new Map([[leader, Date.now()]]),
      created: Date.now(),
    };

    SocialController.parties.set(party.id, party);
    SocialController.playerParty.set(leader, party.id);

    this.logger.verbose(`Party ${party.id} created by ${leader}`);

    return party;
  }

  private async buildPartyResponse(party: Party): Promise<PartyResponse> {
    const xuids = [...party.members.keys()].map((x) => new Xuid(x));

    const players: Player[] = await this.queryBus.execute(
      new GetPlayersQuery(xuids),
    );

    const members: PartyMemberResponse[] = xuids.map((xuid) => {
      const player = players.find((p) => p.xuid.value === xuid.value);

      return {
        xuid: xuid.value,
        gamertag: player?.gamertag?.value ?? xuid.value,
        titleId: player?.titleId?.toString() ?? '0',
        sessionId: player?.sessionId?.value ?? '0'.repeat(16),
        isLeader: xuid.value === party.leaderXuid,
      };
    });

    return {
      partyId: party.id,
      leaderXuid: party.leaderXuid,
      members,
    };
  }

  // Send a game invite to one or more players.
  @Post('/invites/send')
  async SendInvite(@Body() request: InviteSendRequest) {
    const from = this.parseXuid(request.fromXuid);
    const to = this.parseXuids(request.toXuids);
    const from_gamertag = await this.getGamertag(from);

    for (const xuid of to) {
      if (xuid.value === from.value) {
        continue;
      }

      this.enqueueInvite({
        id: randomUUID(),
        kind: 'game',
        fromXuid: from.value,
        fromGamertag: from_gamertag,
        toXuid: xuid.value,
        titleId: (request.titleId ?? '0').toUpperCase(),
        sessionId: (request.sessionId ?? '0'.repeat(16)).toLowerCase(),
        partyId: '',
        message: (request.message ?? '').substring(0, 255),
        created: Date.now(),
      });

      this.logger.verbose(
        `Game invite ${from_gamertag} (${from.value}) -> ${xuid.value}`,
      );
    }

    return { sent: to.length };
  }

  // Called by every client periodically: returns (and consumes) pending
  // invites and the current party state. Also acts as the party heartbeat.
  @Post('/poll')
  async Poll(@Body() request: SocialPollRequest): Promise<SocialPollResponse> {
    const xuid = this.parseXuid(request.xuid);

    this.pruneExpired();

    const pending = SocialController.invites.get(xuid.value) ?? [];
    SocialController.invites.delete(xuid.value);

    const now = Date.now();

    const invites: InviteResponse[] = pending.map((i) => ({
      id: i.id,
      kind: i.kind,
      fromXuid: i.fromXuid,
      fromGamertag: i.fromGamertag,
      titleId: i.titleId,
      sessionId: i.sessionId,
      partyId: i.partyId,
      message: i.message,
      ageSeconds: Math.floor((now - i.created) / 1000),
    }));

    let party: PartyResponse | null = null;

    const party_id = SocialController.playerParty.get(xuid.value);

    if (party_id && SocialController.parties.has(party_id)) {
      const p = SocialController.parties.get(party_id);
      p.members.set(xuid.value, now);
      party = await this.buildPartyResponse(p);
    }

    return { invites, party };
  }

  // Invite players to your party, creating one if you aren't in one yet.
  @Post('/party/invite')
  async PartyInvite(@Body() request: PartyInviteRequest) {
    const from = this.parseXuid(request.fromXuid);
    const to = this.parseXuids(request.toXuids);
    const from_gamertag = await this.getGamertag(from);

    const party = this.getOrCreateParty(from.value);

    for (const xuid of to) {
      if (party.members.has(xuid.value)) {
        continue;
      }

      this.enqueueInvite({
        id: randomUUID(),
        kind: 'party',
        fromXuid: from.value,
        fromGamertag: from_gamertag,
        toXuid: xuid.value,
        titleId: '0',
        sessionId: '0'.repeat(16),
        partyId: party.id,
        message: '',
        created: Date.now(),
      });

      this.logger.verbose(
        `Party invite ${from_gamertag} (${party.id}) -> ${xuid.value}`,
      );
    }

    return this.buildPartyResponse(party);
  }

  @Post('/party/create')
  async PartyCreate(@Body() request: SocialPollRequest) {
    const xuid = this.parseXuid(request.xuid);

    return this.buildPartyResponse(this.getOrCreateParty(xuid.value));
  }

  @Post('/party/join')
  async PartyJoin(@Body() request: PartyJoinRequest) {
    const xuid = this.parseXuid(request.xuid);
    const party = SocialController.parties.get(
      (request.partyId ?? '').toUpperCase(),
    );

    if (!party) {
      throw new NotFoundException('Party no longer exists.');
    }

    if (
      !party.members.has(xuid.value) &&
      party.members.size >= MAX_PARTY_MEMBERS
    ) {
      throw new BadRequestException('Party is full.');
    }

    // Leave any previous party first.
    if (SocialController.playerParty.get(xuid.value) !== party.id) {
      this.removeFromParty(xuid.value);
    }

    party.members.set(xuid.value, Date.now());
    SocialController.playerParty.set(xuid.value, party.id);

    this.logger.verbose(`Party ${party.id}: ${xuid.value} joined`);

    return this.buildPartyResponse(party);
  }

  @Post('/party/leave')
  async PartyLeave(@Body() request: SocialPollRequest) {
    const xuid = this.parseXuid(request.xuid);

    this.removeFromParty(xuid.value);

    return { left: true };
  }

  @Post('/party/kick')
  async PartyKick(@Body() request: PartyKickRequest) {
    const xuid = this.parseXuid(request.xuid);
    const target = this.parseXuid(request.targetXuid);

    const party_id = SocialController.playerParty.get(xuid.value);
    const party = party_id ? SocialController.parties.get(party_id) : null;

    if (!party || party.leaderXuid !== xuid.value) {
      throw new BadRequestException('Only the party leader can kick.');
    }

    if (SocialController.playerParty.get(target.value) === party.id) {
      this.removeFromParty(target.value);
    }

    return this.buildPartyResponse(party);
  }
}
