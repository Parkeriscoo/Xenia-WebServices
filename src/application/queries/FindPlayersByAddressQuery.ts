import IpAddress from 'src/domain/value-objects/IpAddress';
import MacAddress from 'src/domain/value-objects/MacAddress';

export class FindPlayersByAddressQuery {
  constructor(
    public readonly hostAddress: IpAddress,
    public readonly macAddress?: MacAddress,
  ) {}
}
