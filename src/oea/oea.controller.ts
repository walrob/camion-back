import {
  Body,
  Controller,
  DefaultValuePipe,
  Delete,
  Get,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Put,
  Query,
  Res,
  StreamableFile,
} from '@nestjs/common';
import { Response } from 'express';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { OeaService } from './oea.service';
import { sendXlsx } from 'src/common/excel';
import { CreateOeaInspectionDto } from './dto/create-oea-inspection.dto';
import { UpdateOeaInspectionDto } from './dto/update-oea-inspection.dto';
import { UpdateOeaItemDto } from './dto/update-oea-item.dto';
import { SignOeaDto } from './dto/sign-oea.dto';
import { OeaFilterDto } from './dto/oea-filter.dto';
import { SaveOeaTemplateDto } from './dto/save-oea-template.dto';
import { Auth, AuthFeature } from 'src/auth/decorators/auth.decorator';
import { Role } from 'src/common/enums/role.enum';
import { Feature } from 'src/common/enums/feature.enum';
import { RequiresFeature } from 'src/auth/decorators/requires-feature.decorator';
import { ActiveUser } from 'src/common/decorators/active-user.decorator';
import { ActiveUserInterface } from 'src/common/interfaces/active-user.interface';

@ApiTags('OEA')
@ApiBearerAuth()
@RequiresFeature(Feature.OEA)
@Controller('oea')
export class OeaController {
  constructor(private readonly oeaService: OeaService) {}

  @Post()
  @Auth(Role.DRIVER, Role.ADMIN, Role.MANAGER, Role.DISPATCHER, Role.AUDITOR)
  create(
    @Body() dto: CreateOeaInspectionDto,
    @ActiveUser() user: ActiveUserInterface,
  ) {
    return this.oeaService.create(dto, user);
  }

  /**
   * La plantilla de la empresa: los puntos de la norma más los propios.
   *
   * La lectura la abre a cualquiera con sesión —el chofer ve la planilla que va
   * a completar—; editarla es de `admin` y entra con la misma feature que el
   * checklist propio, que es la que vende «plantillas de inspección propias».
   */
  @Get('template')
  @Auth()
  plantilla() {
    return this.oeaService.plantilla();
  }

  @Put('template')
  @AuthFeature(Feature.CHECKLIST_TEMPLATES, Role.ADMIN)
  guardarPlantilla(
    @Body() dto: SaveOeaTemplateDto,
    @ActiveUser() user: ActiveUserInterface,
  ) {
    return this.oeaService.guardarPlantilla(dto.items, user);
  }

  @Get()
  @Auth(Role.ADMIN, Role.MANAGER, Role.DISPATCHER, Role.AUDITOR)
  paginate(
    @Query('page', new DefaultValuePipe(1), ParseIntPipe) page = 1,
    @Query('limit', new DefaultValuePipe(10), ParseIntPipe) limit = 10,
    @Query() filter: OeaFilterDto,
  ) {
    limit = limit > 100 ? 100 : limit;
    return this.oeaService.paginate({ page, limit }, filter);
  }

  // Descarga el listado con los mismos filtros que la tabla, sin paginar.
  // Va antes de ':id' para que Nest no la tome como un id.
  @Get('export')
  @RequiresFeature(Feature.EXPORT_EXCEL)
  @Auth(Role.ADMIN, Role.MANAGER, Role.DISPATCHER, Role.AUDITOR)
  async export(
    @Res({ passthrough: true }) res: Response,
    @Query() filter: OeaFilterDto,
  ): Promise<StreamableFile> {
    const buffer = await this.oeaService.exportXlsx(filter);
    return sendXlsx(res, 'planillas-oea.xlsx', buffer);
  }

  @Get('me')
  @Auth(Role.DRIVER)
  listMine(@ActiveUser() user: ActiveUserInterface) {
    return this.oeaService.listMine(user.id);
  }

  @Get('trip/:tripId')
  @Auth(Role.DRIVER, Role.ADMIN, Role.MANAGER, Role.DISPATCHER, Role.AUDITOR)
  getByTrip(@Param('tripId') tripId: string) {
    return this.oeaService.getByTrip(tripId);
  }

  @Get(':id/integrity')
  @Auth(Role.DRIVER, Role.ADMIN, Role.MANAGER, Role.DISPATCHER, Role.AUDITOR)
  integrity(@Param('id') id: string) {
    return this.oeaService.integridad(id);
  }

  @Get(':id')
  @Auth(Role.DRIVER, Role.ADMIN, Role.MANAGER, Role.DISPATCHER, Role.AUDITOR)
  findOne(@Param('id') id: string) {
    return this.oeaService.findOne(id);
  }

  @Patch('items/:itemId')
  @Auth(Role.DRIVER, Role.ADMIN, Role.MANAGER, Role.DISPATCHER, Role.AUDITOR)
  updateItem(
    @Param('itemId') itemId: string,
    @Body() dto: UpdateOeaItemDto,
    @ActiveUser() user: ActiveUserInterface,
  ) {
    return this.oeaService.updateItem(itemId, dto, user);
  }

  @Patch(':id')
  @Auth(Role.DRIVER, Role.ADMIN, Role.MANAGER, Role.DISPATCHER, Role.AUDITOR)
  update(
    @Param('id') id: string,
    @Body() dto: UpdateOeaInspectionDto,
    @ActiveUser() user: ActiveUserInterface,
  ) {
    return this.oeaService.update(id, dto, user);
  }

  @Post(':id/sign')
  @Auth(Role.DRIVER, Role.ADMIN, Role.MANAGER, Role.DISPATCHER, Role.AUDITOR)
  sign(
    @Param('id') id: string,
    @Body() dto: SignOeaDto,
    @ActiveUser() user: ActiveUserInterface,
  ) {
    return this.oeaService.sign(id, dto, user);
  }

  @Delete(':id')
  @Auth(Role.ADMIN, Role.MANAGER)
  remove(
    @Param('id') id: string,
    @ActiveUser() user: ActiveUserInterface,
  ) {
    return this.oeaService.remove(id, user);
  }
}
