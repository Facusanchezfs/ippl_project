'use strict';
/** @type {import('sequelize-cli').Migration} */
const bcrypt = require('bcryptjs');

// Contraseñas iniciales que se entregan a los usuarios al darlos de alta.
const SUPPORT_PASSWORD = 'Password1';
const TEST_PASSWORD = '1234';

/**
 * Usuarios iniciales del sistema.
 *
 * Única fuente de verdad: tanto up() como down() derivan de este array, para
 * que el insert y el borrado no puedan volver a desincronizarse. Cada entrada
 * define solo lo que varía; el resto de los campos los completa up().
 */
const USERS = [
	{ name: 'Roberta Gorischnik', email: 'robertagoris@gmail.com', role: 'admin' },
	{ name: 'Antonella Gonzalez', email: 'antuggonzalez13@gmail.com', role: 'professional' },
	{ name: 'Ariadna Santos', email: 'ariadnasantosa.psi@gmail.com', role: 'professional' },
	{ name: 'Betty Wajsblat', email: 'sbw.4170@ya.com', role: 'professional' },
	{ name: 'Cecilia Duran', email: 'psimariacecilia.duran@gmail.com', role: 'professional' },
	{ name: 'Delfina Bovier', email: 'bovierdelfina29@gmail.com', role: 'professional' },
	{ name: 'Dora Francou', email: 'dorafrancou@hotmail.com', role: 'professional' },
	{ name: 'Emanuel Cerundolo', email: 'emanuelceru@gmail.com', role: 'professional' },
	{ name: 'Flavia Naves', email: 'flaviaandreanaves@gmail.com', role: 'professional' },
	{ name: 'Florencia Richard', email: 'florenciasrichard@gmail.com', role: 'professional' },
	{ name: 'Gisela Saint Paul', email: 'giselasaintpaul@yahoo.com.ar', role: 'professional' },
	{ name: 'Guillermina López', email: 'analiticabuenosaires@gmail.com', role: 'professional' },
	{ name: 'Juan Rossi', email: 'juann.rossi11@hotmail.com', role: 'professional' },
	{ name: 'Julia Sampedro', email: 'sampedromjulia@gmail.com', role: 'professional' },
	{ name: 'Juliana Badano', email: 'badanojuliana02@gmail.com', role: 'professional' },
	{ name: 'Julieta Basgall', email: 'julieta.basgall@gmail.com', role: 'professional' },
	{ name: 'Karina Garcia', email: 'a.karinagarcia@gmail.com', role: 'professional' },
	{ name: 'Lorena Fogel', email: 'lorenafogel@gmail.com', role: 'professional' },
	{ name: 'Luciana Gennari', email: 'lucianapgennari@yahoo.com.ar', role: 'professional' },
	{ name: 'Luisina Montenegro', email: 'Montenegroluisina@gmail.com', role: 'professional' },
	{ name: 'Maria Fernandez', email: 'mariafernandezcastano@yahoo.com.ar', role: 'professional' },
	{ name: 'Maria Whittingslow', email: 'mariawhi@gmail.com', role: 'professional' },
	{ name: 'Máximo Agüero', email: 'lic.maximoaguero@gmail.com', role: 'professional' },
	{ name: 'Melina Nadal', email: 'melinajnadal@gmail.com', role: 'professional' },
	{ name: 'Mónica Carrazán', email: 'monicacarrazan@live.com.ar', role: 'professional' },
	{ name: 'Natalia Soracco', email: 'nataliasoracco@hotmail.com', role: 'professional' },
	{ name: 'Pablo Reto', email: 'pabloretov@gmail.com', role: 'professional' },
	{ name: 'Rodolfo Cergneux', email: 'rolocergneux@hotmail.com', role: 'professional' },
	{ name: 'Sofia Loker', email: 'sofia.loker@gmail.com', role: 'professional' },
	{ name: 'Sol Campocaracoche', email: 'soledadcampocaracoche@gmail.com', role: 'professional' },
	{ name: 'Tatiana Sfiligoy', email: 'Tatysfiligoy@gmail.com', role: 'professional' },
	{ name: 'Valeria Bregant', email: 'valeriacbregant@gmail.com', role: 'professional' },
	{ name: 'Virginia', email: 'virsaidon@gmail.com', role: 'professional' },
	{ name: 'Jazmin Sanchez', email: 'jazgorissanchez@gmail.com', role: 'content_manager' },
	{ name: 'Agos Benedetti', email: 'agostinabenedetti19@gmail.com', role: 'financial' },
	{ name: 'Test Dev', email: 'test@dev.com', role: 'admin', testUser: true },
];

module.exports = {
	async up(queryInterface) {
		const supportHash = await bcrypt.hash(SUPPORT_PASSWORD, 10);
		const testHash = await bcrypt.hash(TEST_PASSWORD, 10);
		const now = new Date();

		// Insertamos solo los que falten, para que re-ejecutar el seeder sobre una
		// base ya poblada no rompa contra la unique de email.
		const existing = await queryInterface.sequelize.query(
			'SELECT email FROM Users WHERE email IN (:emails)',
			{
				replacements: { emails: USERS.map((u) => u.email) },
				type: queryInterface.sequelize.QueryTypes.SELECT,
			}
		);
		// Comparamos en minúsculas para replicar la unique real: la collation por
		// defecto de MySQL (utf8mb4_0900_ai_ci) es case-insensitive.
		const existingEmails = new Set(existing.map((r) => r.email.toLowerCase()));

		const toInsert = USERS.filter(
			(u) => !existingEmails.has(u.email.toLowerCase())
		).map((u) => ({
			name: u.name,
			email: u.email,
			password: u.testUser ? testHash : supportHash,
			role: u.role,
			status: 'active',
			// Arrancan en 0 a propósito: comisiones y saldos se construyen desde las
			// citas reales, así una base nueva no queda con datos inventados.
			commission: 0,
			saldoTotal: 0,
			saldoPendiente: 0,
			createdAt: now,
			updatedAt: now,
		}));

		if (!toInsert.length) {
			console.log(
				'[20250803012238-create-admin-users] Todos los usuarios ya existen, no hay nada que insertar.'
			);
			return;
		}

		await queryInterface.bulkInsert('Users', toInsert);
		console.log(
			`[20250803012238-create-admin-users] Insertados ${toInsert.length}/${USERS.length} usuarios.`
		);
	},

	async down(queryInterface, Sequelize) {
		// Revierte exactamente los usuarios que inserta up().
		//
		// Nota: Derivations.professionalId (RESTRICT por default de MySQL, no
		// declara onDelete) y RecurringAppointments.professionalId (onDelete:
		// 'RESTRICT') bloquean el borrado si ya hay derivaciones o recurrencias
		// cargadas. Esto es intencional: el down() sirve para deshacer un seed
		// recién aplicado, no para arrastrar datos clínicos en cascada.
		await queryInterface.bulkDelete('Users', {
			email: { [Sequelize.Op.in]: USERS.map((u) => u.email) },
		});
	},
};
