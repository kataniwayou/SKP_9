using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace BaseApi.Service.Persistence.Migrations
{
    /// <summary>
    /// Card turns (Acto): how far a step, workflow or cache card is turned on the board, clockwise in degrees (0, 90,
    /// 180, 270). A nullable integer column on each table; null means not turned, so every card stays as it is.
    /// </summary>
    public partial class AddRotation : Migration
    {
        private static readonly string[] Tables = ["steps", "workflows", "caches"];

        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            foreach (var table in Tables)
            {
                migrationBuilder.AddColumn<int>(
                    name: "rotation",
                    table: table,
                    type: "integer",
                    nullable: true);
            }
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            foreach (var table in Tables)
            {
                migrationBuilder.DropColumn(name: "rotation", table: table);
            }
        }
    }
}
