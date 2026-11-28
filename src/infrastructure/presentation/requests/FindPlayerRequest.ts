import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class FindPlayerRequest {
  @ApiProperty()
  hostAddress: string;

  // Optional: disambiguates players sharing the same IP (same household / NAT).
  @ApiPropertyOptional()
  macAddress?: string;
}
