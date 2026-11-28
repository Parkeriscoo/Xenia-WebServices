import { ConsoleLogger, Controller, Get } from '@nestjs/common';
import { CommandBus, QueryBus } from '@nestjs/cqrs';
import { ApiParam, ApiQuery, ApiTags } from '@nestjs/swagger';
import { Delete, Param, Query } from '@nestjs/common';
import IpAddress from 'src/domain/value-objects/IpAddress';
import MacAddress from 'src/domain/value-objects/MacAddress';
import { DeleteSessionsCommand } from 'src/application/commands/DeleteSessionCommand';
import { RealIP } from 'nestjs-real-ip';
import { ProcessClientAddressCommand } from 'src/application/commands/ProcessClientAddressCommand';
import { FindPlayersByAddressQuery } from 'src/application/queries/FindPlayersByAddressQuery';
import Player from 'src/domain/aggregates/Player';
import { UpdatePlayerCommand } from 'src/application/commands/UpdatePlayerCommand';
import SessionId from 'src/domain/value-objects/SessionId';
import TitleId from 'src/domain/value-objects/TitleId';
import StateFlag, { StateFlags } from 'src/domain/value-objects/StateFlag';

@ApiTags('XNet')
@Controller()
export class XNetController {
  constructor(
    private readonly logger: ConsoleLogger,
    private readonly queryBus: QueryBus,
    private readonly commandBus: CommandBus,
  ) {
    this.logger.setContext(XNetController.name);
  }

  @Get('/whoami')
  async getClientAddress(@RealIP() ip: string) {
    const ipv4 = await this.commandBus.execute(
      new ProcessClientAddressCommand(ip),
    );

    return { address: ipv4 };
  }

  @Delete(['/DeleteSessions/:macAddress', '/DeleteSessions'])
  @ApiQuery({ name: 'hostAddress', description: 'IP Address', required: false })
  @ApiParam({ name: 'macAddress', description: 'Mac Address', required: false })
  async deleteAllSessions(
    @RealIP() ip: string,
    @Query('hostAddress') hostAddress?: string,
    @Param('macAddress') macAddress?: string,
  ) {
    let ipv4 = hostAddress ? hostAddress : ip;

    ipv4 = await this.commandBus.execute(new ProcessClientAddressCommand(ipv4));

    let mac: MacAddress = null;

    try {
      mac = new MacAddress(macAddress);
    } catch {
      this.logger.debug('Deleting session(s) based on IP!');
    }

    const address = new IpAddress(ipv4);

    // Several people can share one public IP (same house / router).
    // Only touch the players belonging to the calling machine.
    const players: Player[] = await this.queryBus.execute(
      new FindPlayersByAddressQuery(address, mac ?? undefined),
    );

    if (!mac) {
      const distinct_macs = new Set(players.map((p) => p.macAddress.value));

      if (distinct_macs.size > 1) {
        // Without a MAC we can't tell whose sessions are whose, so leave
        // everyone alone instead of kicking other players off this IP.
        this.logger.warn(
          `${ipv4} is shared by ${distinct_macs.size} machines and no MAC address was provided, skipping session cleanup.`,
        );
        return;
      }
    }

    await this.commandBus.execute(new DeleteSessionsCommand(address, mac));

    const default_state = new StateFlag(
      StateFlags.ONLINE | StateFlags.JOINABLE | StateFlags.PLAYING,
    );

    for (const player of players) {
      player.setSession(new SessionId('0'.repeat(16)));
      player.setTitleId(new TitleId('0'));
      player.setState(default_state);
      player.setRichPresence('');

      await this.commandBus.execute(
        new UpdatePlayerCommand(player.xuid, player),
      );
    }
  }
}
