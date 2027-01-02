# Spec Delta

## ADDED Requirements

### Requirement: The stand-in for sbx can answer inside the test's process
The stand-in for sbx SHALL answer calls that only read or change its own records inside the process of the test, unless the test asks for the program. Every other call, and every call from another process, SHALL go to the program. Both SHALL work on the same records, so that each sees at once what the other changed.

#### Scenario: A test about something else
- **WHEN** a test of a ticket makes the factory read the rules of a sandbox
- **THEN** no program is started for it, and the factory gets the same answer as from the program

#### Scenario: Two processes
- **WHEN** a test changes a sandbox inside its process, and a program of the factory then asks sbx for that sandbox
- **THEN** the program sees the change

#### Scenario: A test about the calls
- **WHEN** a test asks for the program
- **THEN** each of its calls starts it

#### Scenario: The real sbx
- **WHEN** the factory calls an sbx that is not the stand-in of that test
- **THEN** the call starts that program, also in a test process in which the stand-in answers

## MODIFIED Requirements

### Requirement: The stand-in for sbx is held against the real one
What the stand-in for sbx imitates SHALL be described by one set of tests that runs against the stand-in, as a program and inside the test's process, and against the real sbx.

#### Scenario: The real sbx behaves differently
- **WHEN** a new sbx version answers one of the imitated calls in another way
- **THEN** the sandbox suite fails and names the call

#### Scenario: The two ways differ
- **WHEN** the stand-in gives another output or exit code inside the test's process than as a program
- **THEN** a unit test fails and names the call
