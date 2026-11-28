import { Model } from 'mongoose';
import { ConsoleLogger, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import IPlayerRepository from 'src/domain/repositories/IPlayerRepository';
import Player from 'src/domain/aggregates/Player';
import PlayerDomainMapper from '../mappers/PlayerDomainMapper';
import PlayerPersistenceMapper from '../mappers/PlayerPersistenceMapper';
import { PlayerDocument } from '../models/PlayerSchema';
import Xuid from 'src/domain/value-objects/Xuid';
import IpAddress from 'src/domain/value-objects/IpAddress';
import Gamertag from 'src/domain/value-objects/Gamertag';
import MacAddress from 'src/domain/value-objects/MacAddress';

@Injectable()
export default class PlayerRepository implements IPlayerRepository {
  constructor(
    private readonly logger: ConsoleLogger,
    @InjectModel(Player.name)
    private PlayerModel: Model<PlayerDocument>,
    private readonly playerDomainMapper: PlayerDomainMapper,
    private readonly playerPersistenceMapper: PlayerPersistenceMapper,
  ) {
    this.logger.setContext(PlayerRepository.name);
  }

  public async save(player: Player): Promise<Player> {
    const player_document = await this.PlayerModel.findOneAndUpdate(
      {
        xuid: player.xuid.value,
      },
      this.playerPersistenceMapper.mapToDataModel(player),
      {
        upsert: true,
        returnDocument: 'after',
      },
    );

    return this.playerDomainMapper.mapToDomainModel(player_document);
  }

  public async findByXuids(xuids: Xuid[]): Promise<Player[]> {
    const player_xuids: string[] = xuids.map((_xuid: Xuid) => {
      return _xuid.value;
    });

    const players_docs = await this.PlayerModel.find({
      xuid: player_xuids,
    });

    const players: Player[] = players_docs.map((document) => {
      return this.playerDomainMapper.mapToDomainModel(document);
    });

    return players;
  }

  public async findByXuid(xuid: Xuid): Promise<Player> {
    if (!xuid) {
      return undefined;
    }

    const player = await this.PlayerModel.findOne({
      xuid: xuid.value,
    });

    if (!player) {
      return undefined;
    }

    return this.playerDomainMapper.mapToDomainModel(player);
  }

  // Multiple consoles/PCs can share one public IP (same household / NAT),
  // so narrow by MAC address when we have it.
  private addressFilter(ip: IpAddress, mac?: MacAddress) {
    const filter: Record<string, string> = { hostAddress: ip.value };

    if (mac) {
      filter.macAddress = mac.value;
    }

    return filter;
  }

  public async findByAddress(ip: IpAddress, mac?: MacAddress): Promise<Player> {
    // Prefer the most recently active player when several share the address.
    const player = await this.PlayerModel.findOne(
      this.addressFilter(ip, mac),
    ).sort({ updatedAt: -1 });

    if (!player) {
      return undefined;
    }

    return this.playerDomainMapper.mapToDomainModel(player);
  }

  public async findAllByAddress(
    ip: IpAddress,
    mac?: MacAddress,
  ): Promise<Player[]> {
    const players_docs = await this.PlayerModel.find(
      this.addressFilter(ip, mac),
    );

    return players_docs.map((document) =>
      this.playerDomainMapper.mapToDomainModel(document),
    );
  }

  public async DeleteAllMyProfilesByAddress(
    ip: IpAddress,
    mac?: MacAddress,
  ): Promise<Player[]> {
    const filter = this.addressFilter(ip, mac);

    const players_docs = await this.PlayerModel.find(filter);

    const players: Player[] = players_docs.map((document) => {
      return this.playerDomainMapper.mapToDomainModel(document);
    });

    await this.PlayerModel.deleteMany(filter);

    return players;
  }

  public async findByGamertag(gamertag: Gamertag): Promise<Player> {
    const player = await this.PlayerModel.findOne({
      gamertag: gamertag.value,
    });

    return this.playerDomainMapper.mapToDomainModel(player);
  }
}
