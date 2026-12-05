import {
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseEnumPipe,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Auth } from 'src/auth/decorators/auth.decorator';
import { ActiveUser } from 'src/common/decorators/active-user.decorator';
import { Role } from 'src/common/enums/role.enum';
import { ActiveUserInterface } from 'src/common/interfaces/active-user.interface';
import { TRASH_KINDS, TrashKind, TrashService } from './trash.service';

const KIND_VALUES = Object.fromEntries(TRASH_KINDS.map((k) => [k, k]));

/**
 * Papelera de la empresa (auditoría 3.3, G4). Cada rol ve y recupera sólo lo
 * que puede borrar (ver TrashService); el chofer no tiene papelera.
 */
const CON_PAPELERA = [Role.ADMIN, Role.MANAGER, Role.DISPATCHER, Role.HR, Role.MAINTENANCE];

@ApiTags('Papelera')
@ApiBearerAuth()
@Controller('trash')
export class TrashController {
  constructor(private readonly trash: TrashService) {}

  @Get()
  @Auth(...CON_PAPELERA)
  list(@ActiveUser() user: ActiveUserInterface) {
    return this.trash.list(user);
  }

  @Post(':kind/:id/restore')
  @Auth(...CON_PAPELERA)
  @HttpCode(HttpStatus.OK)
  restore(
    @Param('kind', new ParseEnumPipe(KIND_VALUES)) kind: TrashKind,
    @Param('id', ParseUUIDPipe) id: string,
    @ActiveUser() user: ActiveUserInterface,
  ) {
    return this.trash.restore(kind, id, user);
  }
}
