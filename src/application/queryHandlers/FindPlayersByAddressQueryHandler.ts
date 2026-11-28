import { Inject } from '@nestjs/common';
import { QueryHandler, IQueryHandler } from '@nestjs/cqrs';
import IPlayerRepository, {
  IPlayerRepositorySymbol,
} from 'src/domain/repositories/IPlayerRepository';
import { FindPlayersByAddressQuery } from '../queries/FindPlayersByAddressQuery';

@QueryHandler(FindPlayersByAddressQuery)
export class FindPlayersByAddressQueryHandler implements IQueryHandler<FindPlayersByAddressQuery> {
  constructor(
    @Inject(IPlayerRepositorySymbol)
    private repository: IPlayerRepository,
  ) {}

  async execute(query: FindPlayersByAddressQuery) {
    return this.repository.findAllByAddress(
      query.hostAddress,
      query.macAddress,
    );
  }
}
